/**
 * Client side of the native-messaging bridge: an {@link ExtensionChannel} over
 * the unix socket the native host listens on. The backend, the CLI and the
 * Dreamina provider all reach the user's Chrome through this one path.
 */

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { bridgeSocketDir, bridgePipeName, isPrivateToCurrentUser } from "./bridge-paths.js";
import type { ExtensionChannel } from "./client.js";
import { parseExtensionFrame, type ExtensionFrame, type ExtensionHostToExtFrame } from "./protocol.js";
import {
  BRIDGE_UNAVAILABLE_MESSAGE,
  compareSemver,
  detectExtensionVersionMismatch,
  getRegisteredExtensionHub,
  type BridgeStatus,
  type ExtensionBridgeTransport,
  type ExtensionVersionMismatch
} from "./ws-hub.js";

export {
  BRIDGE_UNAVAILABLE_MESSAGE,
  compareSemver,
  detectExtensionVersionMismatch,
  type BridgeStatus,
  type ExtensionBridgeTransport,
  type ExtensionVersionMismatch
};

/** Overrides socket discovery with an explicit path. */
const SOCKET_ENV = "NODETOOL_BROWSER_BRIDGE_SOCKET";

/** Socket paths of running hosts, newest first. */
export function listBridgeSockets(): string[] {
  const explicit = process.env[SOCKET_ENV];
  if (explicit) return [explicit];
  if (process.platform === "win32") return [bridgePipeName()];
  const dir = bridgeSocketDir();
  // A directory another user created (or opened up) may hold their listener.
  if (!isPrivateToCurrentUser(dir, "directory")) return [];
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith(".sock"));
  } catch {
    return [];
  }
  return names
    .map((name) => path.join(dir, name))
    .filter((file) => isPrivateToCurrentUser(file, "socket"))
    .map((file) => ({ file, mtime: fs.lstatSync(file).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .map((entry) => entry.file);
}

function connect(socketPath: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}

/** Connect to the newest live host, removing the sockets of dead ones. */
async function connectToHost(): Promise<net.Socket> {
  for (const socketPath of listBridgeSockets()) {
    try {
      return await connect(socketPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ECONNREFUSED" && process.platform !== "win32") {
        fs.rmSync(socketPath, { force: true });
      }
    }
  }
  throw new Error(BRIDGE_UNAVAILABLE_MESSAGE);
}

const BRIDGE_STATUS_TIMEOUT_MS = 500;

/**
 * Query the live extension bridge (preferring the in-process WebSocket hub when
 * connected, else falling back to the legacy native-messaging unix socket).
 */
export async function getBridgeStatus(): Promise<BridgeStatus> {
  const hub = getRegisteredExtensionHub();
  if (hub?.isConnected()) {
    return hub.getStatus();
  }
  let socket: net.Socket;
  try {
    socket = await connectToHost();
  } catch {
    return {
      connected: false,
      version: null,
      hostSupportsVersion: false,
      transport: null
    };
  }
  return new Promise<BridgeStatus>((resolve) => {
    let settled = false;
    let buffered = "";
    const finish = (version: string | null, hostSupportsVersion: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve({
        connected: true,
        version,
        hostSupportsVersion,
        transport: "native"
      });
    };
    const timer = setTimeout(() => finish(null, false), BRIDGE_STATUS_TIMEOUT_MS);
    timer.unref?.();
    socket.setEncoding("utf8");
    socket.on("data", (text: string) => {
      buffered += text;
      for (let newline = buffered.indexOf("\n"); newline >= 0; newline = buffered.indexOf("\n")) {
        const frame = parseExtensionFrame(buffered.slice(0, newline));
        buffered = buffered.slice(newline + 1);
        if (!frame) continue;
        if (frame.kind === "bridge_status_result") {
          const trimmed =
            typeof frame.version === "string" && frame.version.trim().length > 0
              ? frame.version.trim()
              : null;
          finish(trimmed, true);
          return;
        }
        if (frame.kind === "pong") {
          finish(null, false);
          return;
        }
      }
    });
    socket.on("error", () => finish(null, false));
    socket.on("close", () => finish(null, false));
    socket.write(
      `${JSON.stringify({ kind: "bridge_status" })}\n${JSON.stringify({ kind: "ping", ts: 0 })}\n`
    );
  });
}

/**
 * Best-effort notification telling the connected extension whether a newer
 * bundled build is available (`null` clears any previously surfaced notice).
 * Never throws; returns `true` when delivered to a live bridge.
 */
export async function notifyBridgeUpdate(bundledVersion: string | null): Promise<boolean> {
  const hub = getRegisteredExtensionHub();
  if (hub?.isConnected()) {
    return hub.notifyUpdate(bundledVersion);
  }
  let socket: net.Socket;
  try {
    socket = await connectToHost();
  } catch {
    return false;
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let buffered = "";
    const finish = (delivered: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(delivered);
    };
    const timer = setTimeout(() => finish(true), BRIDGE_STATUS_TIMEOUT_MS);
    timer.unref?.();
    socket.setEncoding("utf8");
    socket.on("data", (text: string) => {
      buffered += text;
      for (let newline = buffered.indexOf("\n"); newline >= 0; newline = buffered.indexOf("\n")) {
        const frame = parseExtensionFrame(buffered.slice(0, newline));
        buffered = buffered.slice(newline + 1);
        if (frame?.kind === "pong") {
          finish(true);
          return;
        }
      }
    });
    socket.on("error", () => finish(false));
    socket.on("close", () => finish(true));
    socket.write(
      `${JSON.stringify({ kind: "update_available", bundledVersion })}\n${JSON.stringify({ kind: "ping", ts: 0 })}\n`
    );
  });
}

/** Whether a live extension bridge (WebSocket hub or legacy native host) is connected right now. */
export async function isBridgeAvailable(): Promise<boolean> {
  const hub = getRegisteredExtensionHub();
  if (hub?.isConnected()) return true;
  try {
    (await connectToHost()).destroy();
    return true;
  } catch {
    return false;
  }
}

/**
 * Create a channel to the connected extension, preferring the in-process
 * WebSocket hub when live and otherwise falling back to the legacy native
 * messaging unix socket.
 */
export function createSocketChannel(): ExtensionChannel {
  const hub = getRegisteredExtensionHub();
  if (hub?.isConnected()) {
    return hub.createChannel();
  }
  let handler: ((frame: ExtensionFrame) => void) | null = null;
  let pendingError: ExtensionFrame | null = null;
  let socket: net.Socket | null = null;
  let closed = false;
  let busy = true;
  const outbox: string[] = [];

  const emit = (frame: ExtensionFrame): void => {
    if (handler) handler(frame);
    else if (frame.kind === "error") pendingError = frame;
  };

  void connectToHost().then(
    (connected) => {
      if (closed) {
        connected.destroy();
        return;
      }
      socket = connected;
      // An idle bridge connection must not keep the host process alive.
      if (!busy) connected.unref();
      let buffered = "";
      connected.setEncoding("utf8");
      connected.on("data", (text: string) => {
        buffered += text;
        for (let newline = buffered.indexOf("\n"); newline >= 0; newline = buffered.indexOf("\n")) {
          const frame = parseExtensionFrame(buffered.slice(0, newline));
          buffered = buffered.slice(newline + 1);
          if (frame) emit(frame);
        }
      });
      connected.on("error", () => undefined);
      connected.on("close", () => {
        if (!closed) emit({ kind: "error", message: "Extension connection closed" });
      });
      for (const line of outbox.splice(0)) connected.write(line);
    },
    (error: unknown) => {
      emit({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    }
  );

  return {
    send(frame: ExtensionHostToExtFrame): void {
      const line = `${JSON.stringify(frame)}\n`;
      if (socket) socket.write(line);
      else outbox.push(line);
    },
    onMessage(cb: (frame: ExtensionFrame) => void): void {
      handler = cb;
      if (pendingError) {
        const error = pendingError;
        pendingError = null;
        cb(error);
      }
    },
    setBusy(next: boolean): void {
      busy = next;
      if (next) socket?.ref();
      else socket?.unref();
    },
    close(): void {
      closed = true;
      socket?.destroy();
    }
  };
}
