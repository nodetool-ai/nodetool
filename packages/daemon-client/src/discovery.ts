// Discovery and on-demand start of daemon.md 6.2, the TypeScript twin of
// native/daemon/client/src/discovery.cpp.

import { createConnection, type Socket } from "node:net";
import { isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  checkEndpointDir,
  checkSocketOwner,
  namesDatabase,
  readLockHolder,
  type Endpoint
} from "./endpoint.js";
import { BACKLOG_FULL, ClientErrorCode, DaemonError, NOT_LISTENING } from "./errors.js";
import { boundsAfterWelcome, boundsBeforeWelcome, encodeFrame, FrameDecoder, FrameType, type Frame } from "./frame.js";
import { daemonBinary, launchDaemon, processGone, stopped } from "./launch.js";
import { helloHeader, limitsProblem, parseGoodbye, parseWelcome, type Hello, type Welcome, type WireError } from "./messages.js";

const HANDSHAKE_TIMEOUT_MS = 5_000;
const LOST_RACE_WINDOW_MS = 2_000;
// The write wait of 6.3 is 60 s. A contender waits for the drain a little longer.
const DRAIN_WAIT_MS = 75_000;
// The wait before the next connect when the daemon's listen backlog is full.
const BACKLOG_WAIT_MS = 20;

/** One established session. The socket is paused. */
export interface Connected {
  socket: Socket;
  welcome: Welcome;
  /** Set to the bounds after welcome. */
  decoder: FrameDecoder;
  /** The bytes after welcome in the read that carried it, not decoded yet. */
  rest: Uint8Array;
}

export interface DiscoveryInput {
  endpoint: Endpoint;
  hello: Hello;
  /** false: connect only to a daemon that already runs. */
  start: boolean;
  daemonPath?: string;
  daemonArgs: readonly string[];
  startTimeoutMs: number;
  maxLaunches: number;
  /** close() of the client: discovery stops, starts no daemon and rejects with `closed`. */
  signal?: AbortSignal;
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

function connectSocket(path: string): Promise<Socket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const socket = createConnection({ path });
    socket.once("connect", () => {
      socket.removeAllListeners("error");
      // A socket error with no listener would end the process. The handshake
      // and the client see the close that follows it.
      socket.on("error", () => undefined);
      resolvePromise(socket);
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      socket.destroy();
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") {
        rejectPromise(new DaemonError(NOT_LISTENING, `no daemon listens at ${path}`));
      } else if (error.code === "EAGAIN") {
        // Node connects without blocking, so Linux answers a full listen backlog with EAGAIN.
        rejectPromise(new DaemonError(BACKLOG_FULL, `the daemon at ${path} has a full listen backlog`, undefined, true));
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
function readFirstFrame(socket: Socket, decoder: FrameDecoder, signal: AbortSignal | undefined): Promise<FirstFrame> {
  return new Promise((resolvePromise, rejectPromise) => {
    const closedEarly = (): void =>
      done(new DaemonError(ClientErrorCode.offline, "the daemon closed the connection before welcome", undefined, true));
    const onAbort = (): void => done(stopped());
    const timer = setTimeout(closedEarly, HANDSHAKE_TIMEOUT_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    function done(outcome: FirstFrame | DaemonError): void {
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

/** Step 2 alone: connect, send hello, read welcome. `not_listening`: nothing listens. */
export async function handshake(endpoint: Endpoint, hello: Hello, signal?: AbortSignal): Promise<Connected> {
  await checkEndpointDir(endpoint.socketDir);
  const socket = await connectSocket(endpoint.socket);
  try {
    await checkSocketOwner(endpoint.socket);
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
    return await handshake(input.endpoint, input.hello, input.signal);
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

/**
 * Steps 1 to 5 of 6.2, with the start deadline and the launch limit of
 * discovery.cpp. Deadlines use performance.now(), which a change of the wall
 * clock does not move.
 */
export async function discover(input: DiscoveryInput): Promise<Connected> {
  const signal = input.signal;
  let deadline = performance.now() + input.startTimeoutMs;
  let launches = 0;
  let lastWinner = "";
  let last = new DaemonError(ClientErrorCode.noDaemon, `no NodeTool daemon serves ${input.endpoint.database}`, undefined, true);
  for (;;) {
    if (signal?.aborted) {
      throw stopped();
    }
    const session = await attempt(input);
    if (!(session instanceof DaemonError)) {
      return session;
    }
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
    const binary = daemonBinary(input.daemonPath);
    if (binary === null) {
      throw new DaemonError(ClientErrorCode.daemonNotFound, "the nodetool-daemon executable was not found");
    }
    launches += 1;
    let result: Record<string, unknown> | null;
    try {
      result = await launchDaemon(binary, input.endpoint.database, input.daemonArgs, deadline, signal);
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
        while (performance.now() < until) {
          const raced = await attempt(input);
          if (!(raced instanceof DaemonError)) {
            return raced;
          }
          if (!startsDaemon(raced) && raced.code !== BACKLOG_FULL) {
            throw raced;
          }
          await pause(step, signal);
          step = Math.min(step * 2, 200);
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
        `Update this app. The database is at ${text(result, "database")} and this app writes ${text(result, "daemon")}.`,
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
