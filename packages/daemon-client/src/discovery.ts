// Discovery and on-demand start of daemon.md 6.2, the TypeScript twin of
// native/daemon/client/src/discovery.cpp.

import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  checkEndpointDir,
  checkSocketOwner,
  namesDatabase,
  readLockHolder,
  type Endpoint
} from "./endpoint.js";
import { ClientErrorCode, DaemonError, NOT_LISTENING } from "./errors.js";
import { boundsAfterWelcome, boundsBeforeWelcome, encodeFrame, FrameDecoder, FrameType, type Frame } from "./frame.js";
import { daemonBinary, launchDaemon, processGone } from "./launch.js";
import { helloHeader, limitsProblem, parseGoodbye, parseWelcome, type Hello, type Welcome, type WireError } from "./messages.js";

const HANDSHAKE_TIMEOUT_MS = 5_000;
const LOST_RACE_WINDOW_MS = 2_000;
// The write wait of 6.3 is 60 s. A contender waits for the drain a little longer.
const DRAIN_WAIT_MS = 75_000;

/** One established session. The socket is paused, and `decoder` holds the bytes read after welcome. */
export interface Connected {
  socket: Socket;
  welcome: Welcome;
  decoder: FrameDecoder;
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
      } else {
        rejectPromise(new DaemonError(ClientErrorCode.offline, `connect ${path}: ${error.message}`));
      }
    });
  });
}

// The first frame after hello, or an error. Leaves the socket paused.
function readFirstFrame(socket: Socket, decoder: FrameDecoder): Promise<Frame[]> {
  return new Promise((resolvePromise, rejectPromise) => {
    const closedEarly = (): void =>
      done(new DaemonError(ClientErrorCode.offline, "the daemon closed the connection before welcome", undefined, true));
    const timer = setTimeout(closedEarly, HANDSHAKE_TIMEOUT_MS);
    function done(outcome: Frame[] | DaemonError): void {
      clearTimeout(timer);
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
      let frames: Frame[];
      try {
        frames = decoder.feed(chunk);
      } catch (error) {
        done(new DaemonError(ClientErrorCode.protocol, `bad frame before welcome: ${(error as Error).message}`));
        return;
      }
      if (frames.length > 0) {
        done(frames);
      }
    }
    socket.on("data", onData);
    socket.once("close", closedEarly);
    socket.once("error", closedEarly);
  });
}

/** Step 2 alone: connect, send hello, read welcome. `not_listening`: nothing listens. */
export async function handshake(endpoint: Endpoint, hello: Hello): Promise<Connected> {
  await checkEndpointDir(endpoint.socketDir);
  const socket = await connectSocket(endpoint.socket);
  try {
    await checkSocketOwner(endpoint.socket);
    const decoder = new FrameDecoder(boundsBeforeWelcome());
    socket.write(encodeFrame({ type: FrameType.hello, header: helloHeader(hello), payload: new Uint8Array() }, boundsBeforeWelcome()));
    const frames = await readFirstFrame(socket, decoder);
    const first = frames[0];
    if (first.type === FrameType.goodbye) {
      let goodbye;
      try {
        goodbye = parseGoodbye(first.header);
      } catch (error) {
        throw new DaemonError(ClientErrorCode.protocol, `bad goodbye: ${(error as Error).message}`);
      }
      throw goodbyeError(goodbye.error, goodbye.reason);
    }
    if (first.type !== FrameType.welcome || frames.length !== 1) {
      throw new DaemonError(ClientErrorCode.protocol, "the daemon did not answer hello with welcome");
    }
    let welcome: Welcome;
    try {
      welcome = parseWelcome(first.header);
    } catch (error) {
      throw new DaemonError(ClientErrorCode.protocol, `bad welcome: ${(error as Error).message}`);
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
    return { socket, welcome, decoder };
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

async function attempt(input: DiscoveryInput): Promise<Connected | DaemonError> {
  try {
    return await handshake(input.endpoint, input.hello);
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

/** Steps 1 to 5 of 6.2, with the start deadline and the launch limit of discovery.cpp. */
export async function discover(input: DiscoveryInput): Promise<Connected> {
  const deadline = Date.now() + input.startTimeoutMs;
  let launches = 0;
  let lastWinner = "";
  let last = new DaemonError(ClientErrorCode.noDaemon, `no NodeTool daemon serves ${input.endpoint.database}`, undefined, true);
  for (;;) {
    const session = await attempt(input);
    if (!(session instanceof DaemonError)) {
      return session;
    }
    // Nothing listens, or EOF before welcome: start a daemon. Anything else is the answer.
    if (!startsDaemon(session)) {
      throw session;
    }
    if (!input.start) {
      throw last;
    }
    if (launches >= input.maxLaunches || Date.now() >= deadline) {
      throw new DaemonError(ClientErrorCode.startFailed, `the NodeTool daemon did not start: ${last.message}`, undefined, true);
    }
    const binary = daemonBinary(input.daemonPath);
    if (binary === null) {
      throw new DaemonError(ClientErrorCode.daemonNotFound, "the nodetool-daemon executable was not found");
    }
    launches += 1;
    let result: Record<string, unknown> | null;
    try {
      result = await launchDaemon(binary, input.endpoint.database, input.daemonArgs, deadline);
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
        const until = Date.now() + LOST_RACE_WINDOW_MS;
        while (Date.now() < until) {
          const raced = await attempt(input);
          if (!(raced instanceof DaemonError)) {
            return raced;
          }
          if (!startsDaemon(raced)) {
            throw raced;
          }
          await sleep(step);
          step = Math.min(step * 2, 200);
        }
        last = new DaemonError(ClientErrorCode.startFailed, "another daemon holds the folder and does not answer", { subject: "lost_race" }, true);
        continue;
      }
      // The holder runs its exit and still holds the lock. This launch counts
      // toward neither limit, and no daemon starts until the holder is gone:
      // its record changes or its process has ended.
      launches -= 1;
      const holderId = text(result, "instanceId");
      const until = Date.now() + DRAIN_WAIT_MS;
      while (Date.now() < until) {
        const holder = await readLockHolder(input.endpoint.dbDir);
        if (holder.pid <= 0 || holder.instanceId !== holderId || processGone(holder.pid)) {
          break;
        }
        await sleep(200);
      }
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
