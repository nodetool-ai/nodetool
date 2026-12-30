// Discovery and on-demand start of daemon.md 6.2, the TypeScript twin of
// native/daemon/client/src/discovery.cpp.

import { createConnection, type Socket } from "node:net";
import { isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  checkEndpointDir,
  checkSocketOwner,
  isNamedPipePath,
  namesDatabase,
  readLockHolder,
  type Endpoint
} from "./endpoint.js";
import { BACKLOG_FULL, ClientErrorCode, DaemonError, NOT_LISTENING } from "./errors.js";
import { boundsAfterWelcome, boundsBeforeWelcome, encodeFrame, FrameDecoder, FrameType, type Frame } from "./frame.js";
import {
  daemonResolutionError,
  launchDaemon,
  processGone,
  resolveDaemonService,
  stopped,
  type ResolvedService
} from "./launch.js";
import {
  helloHeader,
  isVersionNewer,
  limitsProblem,
  parseGoodbye,
  parseWelcome,
  retireHeader,
  type Hello,
  type Welcome,
  type WireError
} from "./messages.js";
import { connectVerifiedWindowsPipe, type DaemonSocket } from "./windows-pipe.js";

const HANDSHAKE_TIMEOUT_MS = 5_000;
const LOST_RACE_WINDOW_MS = 2_000;
// The write wait of 6.3 is 60 s. A contender waits for the drain a little longer.
const DRAIN_WAIT_MS = 75_000;
const MAX_RETIRE_ATTEMPTS = 2;
// The wait before the next connect when the daemon's listen backlog is full.
const BACKLOG_WAIT_MS = 20;

/** One established session. The socket is paused. */
export interface Connected {
  socket: DaemonSocket;
  welcome: Welcome;
  /** Set to the bounds after welcome. */
  decoder: FrameDecoder;
  /** The bytes after welcome in the read that carried it, not decoded yet. */
  rest: Uint8Array;
}

/**
 * Single-handle Windows named-pipe connector that opens the pipe, verifies
 * ownership on that exact connected handle, and returns the verified transport
 * (or throws before any `hello` frame is written).
 */
export type WindowsPipeConnector = (
  pipePath: string,
  options?: { signal?: AbortSignal }
) => Promise<DaemonSocket>;

export interface DiscoveryInput {
  endpoint: Endpoint;
  hello: Hello;
  /** false: connect only to a daemon that already runs. */
  start: boolean;
  daemonPath?: string;
  daemonArgs: readonly string[];
  startTimeoutMs: number;
  maxLaunches: number;
  /** Bounded wait for EOF after sending `retire` during §6.5 upgrade handoff (default 75 s). */
  retireTimeoutMs?: number;
  /** close() of the client: discovery stops, starts no daemon and rejects with `closed`. */
  signal?: AbortSignal;
  /** Optional immutable environment snapshot for daemon discovery and cold-start launch (`ASTRA2-3`). */
  env?: Readonly<NodeJS.ProcessEnv>;
  /** Optional single-handle Windows pipe connector override (primarily for tests). */
  connectWindowsPipe?: WindowsPipeConnector;
}

/** Whether a failed handshake means that no daemon serves: discovery then starts one. */
export function startsDaemon(error: DaemonError): boolean {
  return error.code === NOT_LISTENING || (error.retryable && (error.code === ClientErrorCode.offline || error.code === "shutting_down"));
}

function goodbyeError(error: WireError | undefined, reason: string | undefined): DaemonError {
  if (!error) {
    return new DaemonError(ClientErrorCode.offline, `the daemon closed the connection${reason ? `: ${reason}` : ""}`, undefined, true);
  }
  const data = (error.data ?? {}) as Record<string, unknown>;
  if (error.code === "wrong_database") {
    // The folder serves another database: other_database of D2.
    return new DaemonError(ClientErrorCode.otherDatabase, `The NodeTool daemon of this folder serves another database: ${String(data.database ?? "")}`, error.data);
  }
  if (error.code === "unsupported" && typeof data.capability === "string") {
    return new DaemonError(ClientErrorCode.missingCapability, error.message, { capability: data.capability });
  }
  return new DaemonError(error.code, error.message, error.data, error.retryable);
}

function connectSocket(path: string, signal?: AbortSignal): Promise<Socket> {
  if (signal?.aborted) {
    return Promise.reject(stopped());
  }
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const socket = createConnection({ path });
    const onAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      socket.removeAllListeners("connect");
      socket.removeAllListeners("error");
      socket.on("error", () => undefined);
      socket.destroy();
      rejectPromise(stopped());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    socket.once("connect", () => {
      if (settled) {
        socket.destroy();
        return;
      }
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      socket.removeAllListeners("error");
      // A socket error with no listener would end the process. The handshake
      // and the client see the close that follows it.
      socket.on("error", () => undefined);
      resolvePromise(socket);
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (settled) {
        return;
      }
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") {
        rejectPromise(new DaemonError(NOT_LISTENING, `no daemon listens at ${path}`));
      } else if (error.code === "EAGAIN" || error.code === "EBUSY") {
        // Linux answers a full Unix listen backlog with EAGAIN; Windows answers ERROR_PIPE_BUSY with EBUSY.
        rejectPromise(new DaemonError(BACKLOG_FULL, `the daemon at ${path} is busy`, undefined, true));
      } else {
        rejectPromise(new DaemonError(ClientErrorCode.offline, `connect ${path}: ${error.message}`));
      }
    });
  });
}

// Sleeps, and rejects with `closed` when `signal` aborts.
async function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  try {
    await sleep(ms, undefined, { signal });
  } catch {
    throw stopped();
  }
}

interface FirstFrame {
  frame: Frame;
  rest: Uint8Array;
}

// The first frame after hello and the bytes after it, or an error. The rest
// is not decoded: after welcome it has other bounds (4.2). Leaves the socket paused.
function readFirstFrame(socket: DaemonSocket, decoder: FrameDecoder, signal: AbortSignal | undefined): Promise<FirstFrame> {
  if (signal?.aborted) {
    return Promise.reject(stopped());
  }
  if (socket.destroyed) {
    return Promise.reject(new DaemonError(ClientErrorCode.offline, "the daemon closed the connection before welcome", undefined, true));
  }
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const closedEarly = (): void =>
      done(new DaemonError(ClientErrorCode.offline, "the daemon closed the connection before welcome", undefined, true));
    const onAbort = (): void => done(stopped());
    const timer = setTimeout(closedEarly, HANDSHAKE_TIMEOUT_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    function done(outcome: FirstFrame | DaemonError): void {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      socket.pause();
      socket.removeListener("data", onData);
      socket.removeListener("close", closedEarly);
      socket.removeListener("error", closedEarly);
      if (outcome instanceof DaemonError) {
        rejectPromise(outcome);
      } else {
        resolvePromise(outcome);
      }
    }
    function onData(chunk: Buffer): void {
      let read: { frames: Frame[]; rest: Uint8Array };
      try {
        read = decoder.feedFirst(chunk);
      } catch (error) {
        done(new DaemonError(ClientErrorCode.protocol, `bad frame before welcome: ${(error as Error).message}`));
        return;
      }
      if (read.frames.length > 0) {
        done({ frame: read.frames[0], rest: read.rest });
      }
    }
    socket.on("data", onData);
    socket.once("close", closedEarly);
    socket.once("error", closedEarly);
  });
}

/** Step 2 alone: connect, verify owner, send hello, read welcome. `not_listening`: nothing listens. */
export async function handshake(
  endpoint: Endpoint,
  hello: Hello,
  signal?: AbortSignal,
  connectWindowsPipe?: WindowsPipeConnector
): Promise<Connected> {
  if (signal?.aborted) {
    throw stopped();
  }
  await checkEndpointDir(endpoint.socketDir);
  if (signal?.aborted) {
    throw stopped();
  }
  const isWindowsPipe = process.platform === "win32" || isNamedPipePath(endpoint.socket);
  let socket: DaemonSocket;
  if (isWindowsPipe) {
    // Single-handle verified Windows pipe transport: opens ONE handle and
    // verifies GetFileType + owner SID on that exact handle before returning.
    const connector =
      connectWindowsPipe ?? ((pipePath, opts) => connectVerifiedWindowsPipe(pipePath, opts));
    socket = await connector(endpoint.socket, { signal });
  } else {
    socket = await connectSocket(endpoint.socket, signal);
  }
  try {
    if (signal?.aborted) {
      throw stopped();
    }
    if (!isWindowsPipe) {
      await checkSocketOwner(endpoint.socket, process.platform);
    }
    if (signal?.aborted) {
      throw stopped();
    }
    if (socket.destroyed) {
      throw new DaemonError(ClientErrorCode.offline, "the daemon closed the connection before welcome", undefined, true);
    }
    const decoder = new FrameDecoder(boundsBeforeWelcome());
    socket.write(encodeFrame({ type: FrameType.hello, header: helloHeader(hello), payload: new Uint8Array() }, boundsBeforeWelcome()));
    const { frame: first, rest } = await readFirstFrame(socket, decoder, signal);
    if (first.type === FrameType.goodbye) {
      let goodbye;
      try {
        goodbye = parseGoodbye(first.header);
      } catch (error) {
        throw new DaemonError(ClientErrorCode.protocol, `bad goodbye: ${(error as Error).message}`);
      }
      throw goodbyeError(goodbye.error, goodbye.reason);
    }
    if (first.type !== FrameType.welcome) {
      throw new DaemonError(ClientErrorCode.protocol, "the daemon did not answer hello with welcome");
    }
    let welcome: Welcome;
    try {
      welcome = parseWelcome(first.header);
    } catch (error) {
      throw new DaemonError(ClientErrorCode.protocol, `bad welcome: ${(error as Error).message}`);
    }
    if (welcome.protocol < hello.protocol.min || welcome.protocol > hello.protocol.max) {
      throw new DaemonError(
        ClientErrorCode.protocol,
        `the daemon chose wire version ${welcome.protocol}, outside ${hello.protocol.min} to ${hello.protocol.max}`
      );
    }
    // A relative path would resolve against the working folder of this process.
    if (!isAbsolute(welcome.database) || !isAbsolute(welcome.dataDir)) {
      throw new DaemonError(ClientErrorCode.protocol, "the welcome names a relative database or data folder");
    }
    // The client closes on a welcome that names other paths or breaks the limit rule (4.3, 4.7).
    if (!(await namesDatabase(endpoint, welcome.database)) || !(await namesDatabase(endpoint, join(welcome.dataDir, endpoint.fileName)))) {
      throw new DaemonError(ClientErrorCode.otherDatabase, `the daemon serves ${welcome.database}, not ${endpoint.database}`, {
        database: welcome.database
      });
    }
    const problem = limitsProblem(welcome.limits);
    if (problem) {
      throw new DaemonError(ClientErrorCode.protocol, `the daemon sent bad limits: ${problem}`);
    }
    decoder.setBounds(boundsAfterWelcome(welcome.limits.maxPayloadBytes));
    return { socket, welcome, decoder, rest };
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

async function attempt(input: DiscoveryInput): Promise<Connected | DaemonError> {
  try {
    return await handshake(input.endpoint, input.hello, input.signal, input.connectWindowsPipe);
  } catch (error) {
    if (error instanceof DaemonError) {
      return error;
    }
    throw error;
  }
}

function text(result: Record<string, unknown>, key: string): string {
  const value = result[key];
  return typeof value === "string" ? value : "";
}

function readDaemonVersionDetail(details: unknown): string {
  if (typeof details !== "object" || details === null || Array.isArray(details) || !("daemonVersion" in details)) {
    return "";
  }
  return typeof details.daemonVersion === "string" ? details.daemonVersion : "";
}

type RetireOutcome =
  | { outcome: "retired" }
  | { outcome: "refused"; error: DaemonError }
  | { outcome: "timeout" };

/**
 * Section 6.5 upgrade handoff: open a connection to the listening daemon,
 * verify its owner, send `retire { reason: "upgrade", successorVersion }`, and
 * wait bounded for EOF (signalling writer.lock release) or a `goodbye` refusal.
 */
export async function requestRetire(
  endpoint: Endpoint,
  successorVersion: string,
  timeoutMs: number = DRAIN_WAIT_MS,
  signal?: AbortSignal,
  connectWindowsPipe?: WindowsPipeConnector
): Promise<RetireOutcome> {
  const deadline = performance.now() + Math.max(1, timeoutMs);
  const isWindowsPipe = process.platform === "win32" || isNamedPipePath(endpoint.socket);
  let socket: DaemonSocket | undefined;
  for (;;) {
    if (signal?.aborted) {
      throw stopped();
    }
    try {
      await checkEndpointDir(endpoint.socketDir);
      if (signal?.aborted) {
        throw stopped();
      }
      if (isWindowsPipe) {
        const connector =
          connectWindowsPipe ?? ((pipePath, opts) => connectVerifiedWindowsPipe(pipePath, opts));
        socket = await connector(endpoint.socket, { signal });
      } else {
        socket = await connectSocket(endpoint.socket, signal);
      }
      if (signal?.aborted) {
        throw stopped();
      }
      if (!isWindowsPipe) {
        await checkSocketOwner(endpoint.socket, process.platform);
      }
      break;
    } catch (error) {
      socket?.destroy();
      socket = undefined;
      if (error instanceof DaemonError && error.code === NOT_LISTENING) {
        return { outcome: "retired" };
      }
      if (error instanceof DaemonError && error.code === BACKLOG_FULL) {
        const remaining = deadline - performance.now();
        if (remaining <= 0) {
          return { outcome: "timeout" };
        }
        await pause(Math.min(BACKLOG_WAIT_MS, remaining), signal);
        continue;
      }
      throw error;
    }
  }
  const activeSocket = socket;
  try {
    if (signal?.aborted) {
      throw stopped();
    }
    if (activeSocket.destroyed) {
      return { outcome: "retired" };
    }
    const decoder = new FrameDecoder(boundsBeforeWelcome());
    activeSocket.write(
      encodeFrame(
        { type: FrameType.retire, header: retireHeader(successorVersion, "upgrade"), payload: new Uint8Array() },
        boundsBeforeWelcome()
      )
    );
    if (signal?.aborted) {
      throw stopped();
    }
    if (activeSocket.destroyed) {
      return { outcome: "retired" };
    }
    const remainingMs = deadline - performance.now();
    if (remainingMs <= 0) {
      activeSocket.destroy();
      return { outcome: "timeout" };
    }
    return await new Promise<RetireOutcome>((resolvePromise, rejectPromise) => {
      let settled = false;
      const finish = (outcome: RetireOutcome | Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        activeSocket.removeListener("data", onData);
        activeSocket.removeListener("close", onClose);
        activeSocket.removeListener("end", onClose);
        activeSocket.removeListener("error", onClose);
        activeSocket.destroy();
        if (outcome instanceof Error) rejectPromise(outcome);
        else resolvePromise(outcome);
      };
      const onClose = (): void => finish({ outcome: "retired" });
      const onAbort = (): void => finish(stopped());
      const timer = setTimeout(() => finish({ outcome: "timeout" }), Math.max(1, remainingMs));
      signal?.addEventListener("abort", onAbort, { once: true });
      const onData = (chunk: Buffer): void => {
        let frames: Frame[];
        try {
          frames = decoder.feed(chunk);
        } catch {
          return;
        }
        for (const frame of frames) {
          if (frame.type === FrameType.goodbye) {
            try {
              const bye = parseGoodbye(frame.header);
              // Only `incompatible` refuses retirement; `shutting_down` or plain
              // `goodbye` indicates an in-progress drain, so keep waiting for EOF
              // (matching `waitRetire` in native/daemon/client/src/discovery.cpp).
              if (bye.error && bye.error.code === "incompatible") {
                finish({ outcome: "refused", error: goodbyeError(bye.error, bye.reason) });
                return;
              }
            } catch {
              // Ignore malformed goodbye and wait for EOF.
            }
          }
        }
      };
      activeSocket.on("data", onData);
      activeSocket.once("end", onClose);
      activeSocket.once("close", onClose);
      activeSocket.once("error", onClose);
    });
  } catch (error) {
    activeSocket.destroy();
    throw error;
  }
}

/**
 * Steps 1 to 5 of 6.2, with §6.5 upgrade handoff, the start deadline and the
 * launch limit of discovery.cpp. Deadlines use performance.now(), which a
 * change of the wall clock does not move.
 */
export async function discover(input: DiscoveryInput): Promise<Connected> {
  const signal = input.signal;
  let deadline = performance.now() + input.startTimeoutMs;
  let launches = 0;
  let servedBySelf = false;
  let retireAttempts = 0;
  let retiredDaemonVersion = "";
  let relaunchedAfterRetire = false;
  let lastWinner = "";
  let last = new DaemonError(ClientErrorCode.noDaemon, `no NodeTool daemon serves ${input.endpoint.database}`, undefined, true);
  const successorVersion = input.hello.client.daemonVersion;
  const retireTimeoutMs = input.retireTimeoutMs ?? DRAIN_WAIT_MS;
  const launchEnv: Readonly<NodeJS.ProcessEnv> | undefined =
    input.env !== undefined ? Object.freeze({ ...input.env }) : undefined;

  const resolveSuccessor = (): ResolvedService =>
    resolveDaemonService(
      input.daemonPath,
      launchEnv !== undefined
        ? { requireCompanionAssets: true, env: launchEnv }
        : { requireCompanionAssets: true }
    );

  const tryRetireOlder = async (runningVersion: string): Promise<boolean> => {
    if (!input.start || !successorVersion || retireAttempts >= MAX_RETIRE_ATTEMPTS) {
      return false;
    }
    // OPUS-9: After retiring once and launching our own resolved binary, do not
    // retire again if the newly launched daemon's version did not increase.
    if (
      relaunchedAfterRetire &&
      retiredDaemonVersion.length > 0 &&
      !isVersionNewer(runningVersion, retiredDaemonVersion)
    ) {
      return false;
    }
    const candidate = resolveSuccessor();
    if (candidate.status !== "found") {
      return false;
    }
    retireAttempts += 1;
    const outcome = await requestRetire(
      input.endpoint,
      successorVersion,
      retireTimeoutMs,
      signal,
      input.connectWindowsPipe
    );
    if (outcome.outcome === "retired") {
      retiredDaemonVersion = runningVersion;
      relaunchedAfterRetire = false;
      deadline = performance.now() + input.startTimeoutMs;
      return true;
    }
    return false;
  };

  const resolveAttempt = async (
    session: Connected | DaemonError
  ): Promise<{ action: "return"; connected: Connected } | { action: "continue" } | { action: "error"; error: DaemonError }> => {
    if (!(session instanceof DaemonError)) {
      const runningVersion = session.welcome.daemon.version;
      const missing = input.hello.want.find((capability) => !session.welcome.capabilities.includes(capability));
      if (missing !== undefined) {
        session.socket.destroy();
        if (!servedBySelf && (await tryRetireOlder(runningVersion))) {
          return { action: "continue" };
        }
        throw new DaemonError(ClientErrorCode.missingCapability, `this daemon lacks ${missing}`, { capability: missing });
      }
      const versionStalledAfterRelaunch =
        relaunchedAfterRetire &&
        retiredDaemonVersion.length > 0 &&
        !isVersionNewer(runningVersion, retiredDaemonVersion);
      if (
        !versionStalledAfterRelaunch &&
        successorVersion &&
        isVersionNewer(successorVersion, runningVersion) &&
        retireAttempts < MAX_RETIRE_ATTEMPTS &&
        input.start &&
        resolveSuccessor().status === "found"
      ) {
        session.socket.destroy();
        if (await tryRetireOlder(runningVersion)) {
          return { action: "continue" };
        }
        // Running daemon could not be retired (e.g. timed out or refused); reconnect and use it since protocols overlap.
        const fallback = await attempt(input);
        if (!(fallback instanceof DaemonError)) {
          return { action: "return", connected: fallback };
        }
        return { action: "continue" };
      }
      return { action: "return", connected: session };
    }
    if (session.code === "incompatible") {
      const runningVersion = readDaemonVersionDetail(session.details);
      const runningKnownOlder =
        runningVersion.length > 0 &&
        Boolean(successorVersion) &&
        isVersionNewer(successorVersion, runningVersion);
      if (runningKnownOlder && (await tryRetireOlder(runningVersion))) {
        return { action: "continue" };
      }
      throw session;
    }
    if (session.code === ClientErrorCode.missingCapability) {
      // TS-21: older running daemon lacks a requested capability (e.g. assets.unified.v1).
      // Perform §6.5 upgrade handoff if a newer daemon binary can be started; fail cleanly
      // with `missing_capability` if retirement is refused/unavailable or our own launched
      // binary still lacks the capability.
      if (!servedBySelf && (await tryRetireOlder(readDaemonVersionDetail(session.details)))) {
        return { action: "continue" };
      }
      throw session;
    }
    return { action: "error", error: session };
  };

  for (;;) {
    if (signal?.aborted) {
      throw stopped();
    }
    const resolved = await resolveAttempt(await attempt(input));
    if (resolved.action === "return") {
      return resolved.connected;
    }
    if (resolved.action === "continue") {
      continue;
    }
    const session = resolved.error;
    // A daemon listens and cannot take the connection yet: connect again, and start none.
    if (session.code === BACKLOG_FULL) {
      if (performance.now() >= deadline) {
        throw new DaemonError(ClientErrorCode.offline, session.message, undefined, true);
      }
      await pause(BACKLOG_WAIT_MS, signal);
      continue;
    }
    // Nothing listens, or EOF before welcome: start a daemon. Anything else is the answer.
    if (!startsDaemon(session)) {
      throw session;
    }
    if (!input.start) {
      throw last;
    }
    if (launches >= input.maxLaunches || performance.now() >= deadline) {
      throw new DaemonError(ClientErrorCode.startFailed, `the NodeTool daemon did not start: ${last.message}`, undefined, true);
    }
    const resolvedDaemon = resolveSuccessor();
    if (resolvedDaemon.status !== "found") {
      throw daemonResolutionError(resolvedDaemon);
    }
    launches += 1;
    let result: Record<string, unknown> | null;
    try {
      result = await launchDaemon(
        resolvedDaemon.executable,
        input.endpoint.database,
        input.daemonArgs,
        deadline,
        signal,
        launchEnv !== undefined ? { env: launchEnv } : undefined
      );
    } catch (error) {
      if (!(error instanceof DaemonError) || error.code !== ClientErrorCode.startFailed) {
        throw error;
      }
      last = error;
      continue;
    }
    if (result === null) {
      last = new DaemonError(ClientErrorCode.startFailed, "the daemon ended before it reported its start", { subject: "no_launch_result" }, true);
      continue;
    }
    const kind = text(result, "result");
    if (kind === "serving") {
      servedBySelf = true;
      if (retireAttempts > 0) {
        relaunchedAfterRetire = true;
      }
      continue;
    }
    if (kind === "lost_race") {
      if (result.draining !== true) {
        // A winner that still starts, such as one that migrates, costs no
        // second launch: the start deadline bounds the wait for one instance (Q23).
        const winner = text(result, "instanceId");
        if (winner && winner === lastWinner) {
          launches -= 1;
        }
        lastWinner = winner;
        // Another daemon won. Connect to it for 2 s, then launch again.
        let step = 25;
        const until = performance.now() + LOST_RACE_WINDOW_MS;
        let retired = false;
        while (performance.now() < until) {
          const raced = await resolveAttempt(await attempt(input));
          if (raced.action === "return") {
            return raced.connected;
          }
          if (raced.action === "continue") {
            retired = true;
            break;
          }
          if (!startsDaemon(raced.error) && raced.error.code !== BACKLOG_FULL) {
            throw raced.error;
          }
          await pause(step, signal);
          step = Math.min(step * 2, 200);
        }
        if (retired) {
          continue;
        }
        last = new DaemonError(ClientErrorCode.startFailed, "another daemon holds the folder and does not answer", { subject: "lost_race" }, true);
        continue;
      }
      // The holder runs its exit and still holds the lock. This launch counts
      // toward neither limit, and no daemon starts until the holder is gone:
      // its record changes or its process has ended. The wait moves the
      // start deadline by its length.
      launches -= 1;
      const holderId = text(result, "instanceId");
      const drainStart = performance.now();
      const until = drainStart + DRAIN_WAIT_MS;
      while (performance.now() < until) {
        const holder = await readLockHolder(input.endpoint.dbDir);
        if (holder.pid <= 0 || holder.instanceId !== holderId || processGone(holder.pid)) {
          break;
        }
        await pause(200, signal);
      }
      deadline += performance.now() - drainStart;
      continue;
    }
    if (kind === "other_database") {
      const served = text(result, "database");
      throw new DaemonError(ClientErrorCode.otherDatabase, `The NodeTool daemon of this folder serves another database: ${served}`, { database: served });
    }
    if (kind === "server_owns") {
      const baseUrl = text(result, "baseUrl");
      throw new DaemonError(
        ClientErrorCode.serverOwns,
        baseUrl ? `A NodeTool server owns this folder: ${baseUrl}` : "A NodeTool server owns this folder and does not publish its address",
        baseUrl ? { baseUrl } : undefined
      );
    }
    if (kind === "busy") {
      const holder = text(result, "holder") || "unknown";
      throw new DaemonError(
        ClientErrorCode.writerLocked,
        `Database is already open in another app (${holder}, PID ${String(result.pid ?? 0)}). Close the other app and try again.`,
        { holder, pid: result.pid ?? 0 }
      );
    }
    if (kind === "schema_too_new") {
      throw new DaemonError(
        ClientErrorCode.schemaTooNew,
        `Update this app. The database is at ${text(result, "database")} and this app writes ${text(result, "daemon")} (daemon: ${resolvedDaemon.executable}).`,
        { database: text(result, "database"), daemon: text(result, "daemon") }
      );
    }
    if (kind === "migration_failed") {
      throw new DaemonError(ClientErrorCode.migrationFailed, `the database migration failed: ${text(result, "message")}`, {
        message: text(result, "message")
      });
    }
    throw new DaemonError(ClientErrorCode.startFailed, `the daemon did not start: ${text(result, "message")}`, { subject: kind || "failed" });
  }
}
