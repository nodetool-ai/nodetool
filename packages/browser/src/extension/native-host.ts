/**
 * The Chrome native messaging host for the NodeTool extension.
 *
 *   NodeTool extension ──stdio (length-prefixed JSON)── native host
 *                                                          │ unix socket, NDJSON
 *                                       backend / CLI / any local client
 *
 * Chrome starts one host per extension connection and ends it when the
 * connection closes, so a live socket always means a live extension. The host
 * multiplexes any number of clients onto the one extension:
 *
 *  - `cdp` ids are rewritten per client and restored on the `cdp_result`.
 *  - Legacy clients (no `sessionId`) acquire exclusive ownership in FIFO order.
 *  - Multi-session clients (with `sessionId`) run concurrently on separate tabs
 *    when the extension supports it, and fall back to FIFO leasing on older
 *    single-tab extensions.
 *  - Heartbeat `ping` frames are answered here.
 */

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { bridgeSocketPath } from "./bridge-paths.js";
import { NativeMessageDecoder, encodeNativeMessage } from "./native-framing.js";
import type { DetachFrame, ExtensionFrame } from "./protocol.js";

type Frame = ExtensionFrame & Record<string, unknown>;

interface Client {
  id: number;
  socket: net.Socket;
  attached: boolean;
  wireSessionId: string | null;
}

interface MultiSession {
  wireSessionId: string;
  clientSessionId: string;
  client: Client;
  attached: boolean;
  releasing: boolean;
  releaseTimer?: ReturnType<typeof setTimeout>;
}

export interface NativeHostOptions {
  /** Messages from Chrome. Defaults to `process.stdin`. */
  input?: Readable;
  /** Messages to Chrome. Defaults to `process.stdout`. */
  output?: Writable;
  /** Socket path to listen on. Defaults to `NODETOOL_BROWSER_BRIDGE_SOCKET`, else `<tmp>/nodetool-browser-bridge-<user>/<pid>.sock`. */
  socketPath?: string;
  /** Called once when the host shuts down. */
  onClose?: () => void;
}

export class NativeHost {
  private readonly input: Readable;
  private readonly output: Writable;
  private readonly socketPath: string;
  private readonly onClose: (() => void) | undefined;
  private readonly server = net.createServer((socket) => this.onClient(socket));
  private readonly decoder = new NativeMessageDecoder();
  private readonly clients = new Map<number, Client>();
  /** Rewritten cdp id → the client and id it came from. */
  private readonly routes = new Map<number, { clientId: number; id: number }>();
  private owner: Client | null = null;
  private readonly waiting: Array<{ client: Client; frame: Frame }> = [];
  private readonly sessionsByWire = new Map<string, MultiSession>();
  private readonly pendingMultiAttaches: Array<{ client: Client; frame: Frame }> = [];
  private multiSessionSupport: "unknown" | "supported" | "legacy" = "unknown";
  private probeSessionId: string | null = null;
  private releasing = false;
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private nextClientId = 1;
  private nextRouteId = 1;
  private nextSessionSeq = 1;
  private connectedVersion: string | null = null;
  private closed = false;

  constructor(options: NativeHostOptions = {}) {
    this.input = options.input ?? process.stdin;
    this.output = options.output ?? process.stdout;
    this.socketPath =
      options.socketPath ?? process.env.NODETOOL_BROWSER_BRIDGE_SOCKET ?? bridgeSocketPath(process.pid);
    this.onClose = options.onClose;
  }

  /** Manifest version announced by the connected extension, or `null` if none yet. */
  getConnectedVersion(): string | null {
    return this.connectedVersion;
  }

  /** Bind the socket and start reading from Chrome. Resolves once listening. */
  async start(): Promise<string> {
    if (process.platform !== "win32") {
      const dir = path.dirname(this.socketPath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const stat = fs.lstatSync(dir);
      if (!stat.isDirectory() || stat.uid !== process.getuid?.()) {
        throw new Error(
          `Refusing to use ${dir}: it is not a directory owned by this user. Remove it, or set NODETOOL_BROWSER_BRIDGE_SOCKET to a private path.`
        );
      }
      fs.chmodSync(dir, 0o700);
      fs.rmSync(this.socketPath, { force: true });
    }
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.socketPath, () => {
        this.server.off("error", reject);
        resolve();
      });
    });
    if (process.platform !== "win32") fs.chmodSync(this.socketPath, 0o600);

    this.input.on("data", (chunk: Buffer) => {
      try {
        for (const message of this.decoder.push(chunk)) this.fromChrome(message);
      } catch {
        // A malformed stream cannot be resynchronised: end the host.
        void this.close();
      }
    });
    this.input.on("end", () => void this.close());
    this.input.on("close", () => void this.close());
    return this.socketPath;
  }

  /** Close the socket, drop clients and remove the socket file. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.releaseTimer);
    for (const session of this.sessionsByWire.values()) clearTimeout(session.releaseTimer);
    this.sessionsByWire.clear();
    this.pendingMultiAttaches.length = 0;
    for (const client of this.clients.values()) client.socket.destroy();
    this.clients.clear();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    if (process.platform !== "win32") fs.rmSync(this.socketPath, { force: true });
    this.onClose?.();
  }

  private fromChrome(message: unknown): void {
    if (typeof message !== "object" || message === null) return;
    const frame = message as Frame;
    const wireSessionId = typeof frame.sessionId === "string" ? frame.sessionId : undefined;
    switch (frame.kind) {
      case "hello": {
        this.connectedVersion =
          typeof frame.version === "string" && frame.version.trim().length > 0
            ? frame.version.trim()
            : null;
        return;
      }
      case "cdp_result": {
        const route = this.routes.get(frame.id);
        if (!route) return;
        this.routes.delete(frame.id);
        const { sessionId: _wire, ...rest } = frame;
        this.sendTo(route.clientId, { ...rest, id: route.id });
        return;
      }
      case "attached": {
        if (wireSessionId !== undefined) {
          const session = this.sessionsByWire.get(wireSessionId);
          if (!session) return;
          this.multiSessionSupport = "supported";
          if (this.probeSessionId === wireSessionId) this.probeSessionId = null;
          if (session.releasing || !this.clients.has(session.client.id)) {
            this.toChrome({
              kind: "detach",
              sessionId: wireSessionId,
              reason: "Client disconnected"
            });
            this.dispatchMultiAttaches();
            return;
          }
          session.attached = true;
          this.sendTo(session.client.id, { ...frame, sessionId: session.clientSessionId });
          this.dispatchMultiAttaches();
          return;
        }
        if (this.probeSessionId !== null) {
          // Connected extension omitted `sessionId` on `attached`: legacy single-tab relay.
          const session = this.sessionsByWire.get(this.probeSessionId);
          this.sessionsByWire.delete(this.probeSessionId);
          this.probeSessionId = null;
          this.multiSessionSupport = "legacy";
          for (const queued of this.pendingMultiAttaches.splice(0)) {
            this.waiting.push(queued);
          }
          if (session) {
            clearTimeout(session.releaseTimer);
            session.client.wireSessionId = null;
            if (session.releasing || !this.clients.has(session.client.id)) {
              this.owner = session.client;
              this.startLegacyRelease(session.client, "Client disconnected");
              return;
            }
            session.client.attached = true;
            this.owner = session.client;
            this.sendTo(session.client.id, frame);
          }
          if (!this.owner) this.attachNext();
          return;
        }
        if (this.owner) {
          if (this.releasing || !this.clients.has(this.owner.id)) {
            this.toChrome({ kind: "detach", reason: "Client disconnected" });
            return;
          }
          this.owner.attached = true;
          this.sendTo(this.owner.id, frame);
        }
        return;
      }
      case "detach":
      case "error": {
        if (wireSessionId !== undefined) {
          const session = this.sessionsByWire.get(wireSessionId);
          if (!session) return;
          clearTimeout(session.releaseTimer);
          this.sessionsByWire.delete(wireSessionId);
          if (this.probeSessionId === wireSessionId) this.probeSessionId = null;
          session.client.wireSessionId = null;
          session.client.attached = false;
          this.sendTo(session.client.id, { ...frame, sessionId: session.clientSessionId });
          if (this.sessionsByWire.size === 0) this.attachNext();
          this.dispatchMultiAttaches();
          return;
        }
        if (this.probeSessionId !== null) {
          const session = this.sessionsByWire.get(this.probeSessionId);
          this.sessionsByWire.delete(this.probeSessionId);
          this.probeSessionId = null;
          if (session) {
            clearTimeout(session.releaseTimer);
            session.client.wireSessionId = null;
            session.client.attached = false;
            this.sendTo(session.client.id, frame);
          }
          if (this.sessionsByWire.size === 0) this.attachNext();
          this.dispatchMultiAttaches();
          return;
        }
        if (this.owner) {
          this.owner.attached = false;
          this.sendTo(this.owner.id, frame);
        }
        this.owner = null;
        clearTimeout(this.releaseTimer);
        this.releaseTimer = undefined;
        this.releasing = false;
        this.attachNext();
        if (!this.owner) this.dispatchMultiAttaches();
        return;
      }
      default: {
        if (wireSessionId) {
          const session = this.sessionsByWire.get(wireSessionId);
          if (session?.attached) {
            this.sendTo(session.client.id, { ...frame, sessionId: session.clientSessionId });
          }
          return;
        }
        if (this.owner?.attached) this.sendTo(this.owner.id, frame);
      }
    }
  }

  private onClient(socket: net.Socket): void {
    const client: Client = { id: this.nextClientId++, socket, attached: false, wireSessionId: null };
    this.clients.set(client.id, client);
    let buffered = "";
    socket.setEncoding("utf8");
    socket.on("data", (text: string) => {
      buffered += text;
      for (let newline = buffered.indexOf("\n"); newline >= 0; newline = buffered.indexOf("\n")) {
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        if (line.trim()) this.fromClient(client, line);
      }
    });
    socket.on("error", () => undefined);
    socket.on("close", () => this.onClientGone(client));
  }

  private fromClient(client: Client, line: string): void {
    let frame: Frame;
    try {
      frame = JSON.parse(line) as Frame;
    } catch {
      return;
    }
    switch (frame.kind) {
      case "ping":
        this.sendTo(client.id, { kind: "pong", ts: frame.ts });
        return;
      case "bridge_status":
        this.sendTo(client.id, {
          kind: "bridge_status_result",
          version: this.connectedVersion
        });
        return;
      case "update_available": {
        const bundledVersion =
          typeof frame.bundledVersion === "string" && frame.bundledVersion.trim().length > 0
            ? frame.bundledVersion.trim()
            : null;
        this.toChrome({ kind: "update_available", bundledVersion }, client.id);
        return;
      }
      case "cdp": {
        if (client.wireSessionId) {
          const session = this.sessionsByWire.get(client.wireSessionId);
          if (!session || !session.attached) {
            this.sendTo(client.id, { kind: "cdp_result", id: frame.id, error: { message: "Client does not own the browser tab" } });
            return;
          }
          const routeId = this.nextRouteId++;
          this.routes.set(routeId, { clientId: client.id, id: frame.id });
          this.toChrome({ ...frame, id: routeId, sessionId: session.wireSessionId }, client.id);
          return;
        }
        if (client !== this.owner || !client.attached) {
          this.sendTo(client.id, { kind: "cdp_result", id: frame.id, error: { message: "Client does not own the browser tab" } });
          return;
        }
        const routeId = this.nextRouteId++;
        this.routes.set(routeId, { clientId: client.id, id: frame.id });
        this.toChrome({ ...frame, id: routeId }, client.id);
        return;
      }
      case "attach": {
        const clientSessionId = typeof frame.sessionId === "string" && frame.sessionId.length > 0 ? frame.sessionId : null;
        if (clientSessionId && this.multiSessionSupport !== "legacy") {
          if (client.wireSessionId !== null || this.pendingMultiAttaches.some((entry) => entry.client === client)) return;
          this.pendingMultiAttaches.push({ client, frame });
          this.dispatchMultiAttaches();
          return;
        }
        if (client === this.owner || this.waiting.some((entry) => entry.client === client)) return;
        this.waiting.push({ client, frame });
        this.attachNext();
        return;
      }
      case "detach":
        this.release(
          client,
          typeof frame.reason === "string" ? frame.reason : undefined,
          frame.closeTab === true
        );
        return;
      default:
        if (client.wireSessionId) {
          const session = this.sessionsByWire.get(client.wireSessionId);
          if (session?.attached) this.toChrome({ ...frame, sessionId: session.wireSessionId }, client.id);
        } else if (client === this.owner && client.attached) {
          this.toChrome(frame, client.id);
        }
    }
  }

  private onClientGone(client: Client): void {
    this.clients.delete(client.id);
    for (const [routeId, route] of this.routes) {
      if (route.clientId === client.id) this.routes.delete(routeId);
    }
    this.release(client, "Client disconnected");
  }

  private release(client: Client, reason?: string, closeTab = false): void {
    for (let i = this.waiting.length - 1; i >= 0; i--) {
      if (this.waiting[i].client === client) this.waiting.splice(i, 1);
    }
    for (let i = this.pendingMultiAttaches.length - 1; i >= 0; i--) {
      if (this.pendingMultiAttaches[i].client === client) this.pendingMultiAttaches.splice(i, 1);
    }
    if (client.wireSessionId) {
      const session = this.sessionsByWire.get(client.wireSessionId);
      if (!session || session.releasing) return;
      session.releasing = true;
      session.attached = false;
      const detach: DetachFrame = { kind: "detach", sessionId: session.wireSessionId, reason };
      if (closeTab) detach.closeTab = true;
      this.toChrome(detach);
      session.releaseTimer = setTimeout(() => {
        if (this.sessionsByWire.get(session.wireSessionId) !== session) return;
        this.sessionsByWire.delete(session.wireSessionId);
        if (this.probeSessionId === session.wireSessionId) this.probeSessionId = null;
        session.client.wireSessionId = null;
        if (this.sessionsByWire.size === 0) this.attachNext();
        this.dispatchMultiAttaches();
      }, 5_000);
      session.releaseTimer.unref();
      return;
    }
    if (client !== this.owner || this.releasing) return;
    this.startLegacyRelease(client, reason);
  }

  private startLegacyRelease(client: Client, reason?: string): void {
    this.releasing = true;
    client.attached = false;
    this.toChrome({ kind: "detach", reason });
    clearTimeout(this.releaseTimer);
    this.releaseTimer = setTimeout(() => {
      if (this.owner !== client || !this.releasing) return;
      this.releaseTimer = undefined;
      this.owner = null;
      this.releasing = false;
      const message =
        "Browser extension did not acknowledge tab release. Update the NodeTool extension and reconnect it.";
      for (const entry of this.waiting.splice(0)) {
        this.sendTo(entry.client.id, { kind: "error", message });
      }
      for (const entry of this.pendingMultiAttaches.splice(0)) {
        this.sendTo(entry.client.id, { kind: "error", message });
      }
    }, 5_000);
    this.releaseTimer.unref();
  }

  private dispatchMultiAttaches(): void {
    if (this.owner || this.releasing) return;
    if (this.multiSessionSupport === "legacy") {
      for (const queued of this.pendingMultiAttaches.splice(0)) {
        this.waiting.push(queued);
      }
      this.attachNext();
      return;
    }
    // Do not starve a waiting exclusive legacy client behind continuous multi-session attaches.
    if (this.waiting.length > 0) return;
    while (this.pendingMultiAttaches.length > 0) {
      if (this.multiSessionSupport === "unknown" && this.probeSessionId !== null) return;
      const next = this.pendingMultiAttaches.shift()!;
      if (!this.clients.has(next.client.id)) continue;
      const wireSessionId = `s${this.nextSessionSeq++}`;
      const clientSessionId = next.frame.sessionId as string;
      next.client.wireSessionId = wireSessionId;
      this.sessionsByWire.set(wireSessionId, {
        wireSessionId,
        clientSessionId,
        client: next.client,
        attached: false,
        releasing: false
      });
      if (this.multiSessionSupport === "unknown") {
        this.probeSessionId = wireSessionId;
      }
      if (!this.toChrome({ ...next.frame, sessionId: wireSessionId }, next.client.id)) {
        this.sessionsByWire.delete(wireSessionId);
        next.client.wireSessionId = null;
        if (this.probeSessionId === wireSessionId) {
          this.probeSessionId = null;
        }
      }
    }
  }

  private attachNext(): void {
    if (this.owner || this.releasing || this.sessionsByWire.size > 0) return;
    while (this.waiting.length > 0) {
      const next = this.waiting.shift()!;
      if (!this.clients.has(next.client.id)) continue;
      this.owner = next.client;
      let sent: boolean;
      if (this.multiSessionSupport === "legacy" && "sessionId" in next.frame) {
        const { sessionId: _ignored, ...legacyFrame } = next.frame;
        sent = this.toChrome(legacyFrame, next.client.id);
      } else {
        sent = this.toChrome(next.frame, next.client.id);
      }
      if (!sent) {
        this.owner = null;
        continue;
      }
      return;
    }
  }

  private toChrome(frame: unknown, clientId?: number): boolean {
    if (this.closed) return false;
    let encoded: Buffer;
    try {
      encoded = encodeNativeMessage(frame);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (clientId !== undefined) {
        const record =
          typeof frame === "object" && frame !== null
            ? (frame as Record<string, unknown>)
            : null;
        if (record?.kind === "cdp" && typeof record.id === "number") {
          const route = this.routes.get(record.id);
          if (route && route.clientId === clientId) {
            this.routes.delete(record.id);
            this.sendTo(clientId, {
              kind: "cdp_result",
              id: route.id,
              error: { message }
            });
            return false;
          }
        }
        this.sendTo(clientId, { kind: "error", message });
      }
      return false;
    }
    this.output.write(encoded);
    return true;
  }

  private sendTo(clientId: number, frame: unknown): void {
    this.clients.get(clientId)?.socket.write(`${JSON.stringify(frame)}\n`);
  }
}

/** Run the host on this process's stdio until Chrome closes the connection. */
export async function runNativeHost(): Promise<void> {
  const host = new NativeHost({ onClose: () => process.exit(0) });
  await host.start();
  process.on("SIGTERM", () => void host.close());
  process.on("SIGINT", () => void host.close());
}
