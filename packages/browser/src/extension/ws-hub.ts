/**
 * In-process WebSocket hub for the Chrome extension CDP relay.
 *
 * Mirrors {@link NativeHost}'s multiplexing semantics (multi-session concurrent
 * tabs, legacy FIFO leasing, per-client CDP id rewriting, version tracking, and
 * update notifications) directly inside the local NodeTool server process over
 * a WebSocket connection, eliminating the native messaging host and its 1 MB
 * message ceiling.
 */

import { createLogger } from "@nodetool-ai/config";
import type { ExtensionChannel } from "./client.js";
import {
  parseExtensionFrame,
  type AttachFrame,
  type CdpCommandFrame,
  type DetachFrame,
  type ExtensionFrame,
  type ExtensionHostToExtFrame
} from "./protocol.js";

const log = createLogger("nodetool.browser.extension");

/** Transport backing a live Chrome extension bridge connection. */
export type ExtensionBridgeTransport = "websocket" | "native";

/** Connection and extension version snapshot reported by a live bridge. */
export interface BridgeStatus {
  /** Whether an extension bridge is connected right now. */
  connected: boolean;
  /** Connected extension version from `hello`, or `null` for legacy extensions. */
  version: string | null;
  /**
   * Whether the connected bridge reports extension version metadata. `false`
   * when a legacy native host ignored `bridge_status` and answered `pong`
   * (or timed out), distinguishing an outdated host from an outdated extension.
   */
  hostSupportsVersion: boolean;
  /** Active bridge transport (`"websocket"` or `"native"`), or `null` when disconnected. */
  transport: ExtensionBridgeTransport | null;
}

/** Classification of a version mismatch between the connected extension/host and bundled build. */
export type ExtensionVersionMismatch =
  | "outdated"
  | "ahead"
  | "legacy"
  | "host_outdated"
  | null;

export const BRIDGE_UNAVAILABLE_MESSAGE =
  "The NodeTool browser extension is not connected. Set it up in Settings → Integrations → Browser extension:\n" +
  "1. Install or load the NodeTool Chrome extension.\n" +
  "2. Click Connect extension in Browser extension settings to pair Chrome.\n" +
  "3. Open the site in Chrome and sign in.\n" +
  "If it is already installed, reload it in chrome://extensions and reconnect.";

interface ParsedSemver {
  parts: number[];
  prerelease: string | null;
}

function parseSemver(raw: string): ParsedSemver {
  const cleaned = raw.trim().replace(/^v/i, "").split("+")[0] ?? "";
  const dashIndex = cleaned.indexOf("-");
  const core = dashIndex >= 0 ? cleaned.slice(0, dashIndex) : cleaned;
  const prerelease = dashIndex >= 0 ? cleaned.slice(dashIndex + 1) : null;
  const parts = core.split(".").map((segment) => {
    const parsed = Number.parseInt(segment, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  });
  return { parts, prerelease };
}

/**
 * Compare two dotted semver / Chrome extension version strings.
 * Returns `-1` when `a < b`, `0` when equal, and `1` when `a > b`.
 */
export function compareSemver(a: string, b: string): number {
  const left = parseSemver(a);
  const right = parseSemver(b);
  const length = Math.max(left.parts.length, right.parts.length);
  for (let i = 0; i < length; i++) {
    const l = left.parts[i] ?? 0;
    const r = right.parts[i] ?? 0;
    if (l < r) return -1;
    if (l > r) return 1;
  }
  if (left.prerelease === right.prerelease) return 0;
  if (left.prerelease !== null && right.prerelease === null) return -1;
  if (left.prerelease === null && right.prerelease !== null) return 1;
  return (left.prerelease ?? "").localeCompare(right.prerelease ?? "");
}

/**
 * Classify any version mismatch between the live bridge (`BridgeStatus`) and
 * the bundled extension version.
 */
export function detectExtensionVersionMismatch(
  bridge: BridgeStatus,
  bundledVersion: string | null
): ExtensionVersionMismatch {
  if (!bridge.connected) return null;
  if (!bridge.hostSupportsVersion) return "host_outdated";
  if (bundledVersion === null) return null;
  if (bridge.version === null) return "legacy";
  const cmp = compareSemver(bridge.version, bundledVersion);
  if (cmp < 0) return "outdated";
  if (cmp > 0) return "ahead";
  return null;
}

/** Minimal WebSocket-like transport accepted by {@link ExtensionWsHub.attachExtension}. */
export interface ExtensionWsSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  readonly readyState: number;
}

const WS_READY_STATE_OPEN = 1;
const RELEASE_TIMEOUT_MS = 5_000;

interface HubClient {
  id: number;
  attached: boolean;
  wireSessionId: string | null;
  closed: boolean;
  handler: ((frame: ExtensionFrame) => void) | null;
  pending: ExtensionFrame[];
}

interface HubMultiSession {
  wireSessionId: string;
  clientSessionId: string;
  client: HubClient;
  attached: boolean;
  releasing: boolean;
  releaseTimer?: ReturnType<typeof setTimeout>;
}

/**
 * In-process extension hub bridging one live Chrome extension WebSocket to any
 * number of local {@link ExtensionChannel} consumers.
 */
export class ExtensionWsHub {
  private extensionSocket: ExtensionWsSocket | null = null;
  private connectedVersion: string | null = null;
  private protocolVersion: number | null = null;
  private capabilities: string[] = [];
  private readonly clients = new Map<number, HubClient>();
  private readonly routes = new Map<number, { clientId: number; id: number }>();
  private owner: HubClient | null = null;
  private readonly waiting: Array<{ client: HubClient; frame: AttachFrame }> = [];
  private readonly sessionsByWire = new Map<string, HubMultiSession>();
  private readonly pendingMultiAttaches: Array<{ client: HubClient; frame: AttachFrame }> = [];
  private multiSessionSupport: "unknown" | "supported" | "legacy" = "unknown";
  private probeSessionId: string | null = null;
  private releasing = false;
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private nextClientId = 1;
  private nextRouteId = 1;
  private nextSessionSeq = 1;

  /** Whether an extension WebSocket is currently attached and open. */
  isConnected(): boolean {
    return (
      this.extensionSocket !== null &&
      this.extensionSocket.readyState === WS_READY_STATE_OPEN
    );
  }

  /** Version reported by the connected extension's `hello` frame, or `null`. */
  getConnectedVersion(): string | null {
    return this.isConnected() ? this.connectedVersion : null;
  }

  /** Protocol version reported by the connected extension's `hello` frame, or `null`. */
  getProtocolVersion(): number | null {
    return this.isConnected() ? this.protocolVersion : null;
  }

  /** Capability list reported by the connected extension's `hello` frame. */
  getCapabilities(): readonly string[] {
    return this.isConnected() ? [...this.capabilities] : [];
  }

  /** Current {@link BridgeStatus} snapshot for this hub. */
  getStatus(): BridgeStatus {
    if (!this.isConnected()) {
      return {
        connected: false,
        version: null,
        hostSupportsVersion: true,
        transport: null
      };
    }
    return {
      connected: true,
      version: this.connectedVersion,
      hostSupportsVersion: true,
      transport: "websocket"
    };
  }

  /**
   * Attach an authenticated extension WebSocket, replacing any previous socket
   * cleanly. Returns an idempotent detach callback bound to this socket.
   */
  attachExtension(socket: ExtensionWsSocket): () => void {
    const previous = this.extensionSocket;
    if (previous && previous !== socket) {
      this.resetConnectionState("Replaced by newer extension connection");
      try {
        previous.close(4000, "Replaced by newer extension connection");
      } catch {
        // Ignore close errors on an already closing socket.
      }
    }
    this.extensionSocket = socket;
    this.connectedVersion = null;
    this.protocolVersion = null;
    this.capabilities = [];
    this.multiSessionSupport = "unknown";
    this.probeSessionId = null;

    let detached = false;
    return (): void => {
      if (detached) return;
      detached = true;
      this.handleExtensionDisconnect(socket);
    };
  }

  /** Feed an inbound JSON frame from an attached extension WebSocket. */
  handleExtensionMessage(socket: ExtensionWsSocket, raw: string): void {
    if (socket !== this.extensionSocket) return;
    const frame = parseExtensionFrame(raw);
    if (!frame) return;

    switch (frame.kind) {
      case "hello": {
        this.connectedVersion =
          typeof frame.version === "string" && frame.version.trim().length > 0
            ? frame.version.trim()
            : null;
        this.protocolVersion =
          typeof frame.protocolVersion === "number" &&
          Number.isFinite(frame.protocolVersion)
            ? frame.protocolVersion
            : null;
        this.capabilities = Array.isArray(frame.capabilities)
          ? frame.capabilities.filter((item): item is string => typeof item === "string")
          : [];
        log.info("Extension hello received", {
          version: this.connectedVersion,
          protocolVersion: this.protocolVersion,
          capabilities: this.capabilities
        });
        if (this.capabilities.includes("multi-session")) {
          this.multiSessionSupport = "supported";
          this.probeSessionId = null;
          this.dispatchMultiAttaches();
        }
        return;
      }
      case "ping": {
        this.toExtension({ kind: "pong", ts: frame.ts });
        return;
      }
      case "pong":
        return;
      case "cdp_result": {
        const route = this.routes.get(frame.id);
        if (!route) return;
        this.routes.delete(frame.id);
        const forwarded: ExtensionFrame = {
          kind: "cdp_result",
          id: route.id
        };
        if (frame.result !== undefined) forwarded.result = frame.result;
        if (frame.error !== undefined) forwarded.error = frame.error;
        this.sendToClient(route.clientId, forwarded);
        return;
      }
      case "attached": {
        const wireSessionId =
          typeof frame.sessionId === "string" ? frame.sessionId : undefined;
        if (wireSessionId !== undefined) {
          const session = this.sessionsByWire.get(wireSessionId);
          if (!session) return;
          this.multiSessionSupport = "supported";
          if (this.probeSessionId === wireSessionId) this.probeSessionId = null;
          if (
            session.releasing ||
            session.client.closed ||
            !this.clients.has(session.client.id)
          ) {
            this.toExtension({
              kind: "detach",
              sessionId: wireSessionId,
              reason: "Client disconnected"
            });
            this.dispatchMultiAttaches();
            return;
          }
          session.attached = true;
          this.sendToClient(session.client.id, {
            kind: "attached",
            tabId: frame.tabId,
            sessionId: session.clientSessionId
          });
          this.dispatchMultiAttaches();
          return;
        }
        if (this.probeSessionId !== null) {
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
            if (
              session.releasing ||
              session.client.closed ||
              !this.clients.has(session.client.id)
            ) {
              this.owner = session.client;
              this.startLegacyRelease(session.client, "Client disconnected");
              return;
            }
            session.client.attached = true;
            this.owner = session.client;
            this.sendToClient(session.client.id, frame);
          }
          if (!this.owner) this.attachNext();
          return;
        }
        if (this.owner) {
          if (
            this.releasing ||
            this.owner.closed ||
            !this.clients.has(this.owner.id)
          ) {
            this.toExtension({ kind: "detach", reason: "Client disconnected" });
            return;
          }
          this.owner.attached = true;
          this.sendToClient(this.owner.id, frame);
        }
        return;
      }
      case "detach":
      case "error": {
        const wireSessionId =
          typeof frame.sessionId === "string" ? frame.sessionId : undefined;
        if (wireSessionId !== undefined) {
          const session = this.sessionsByWire.get(wireSessionId);
          if (!session) return;
          clearTimeout(session.releaseTimer);
          this.sessionsByWire.delete(wireSessionId);
          if (this.probeSessionId === wireSessionId) this.probeSessionId = null;
          session.client.wireSessionId = null;
          session.client.attached = false;
          this.sendToClient(session.client.id, {
            ...frame,
            sessionId: session.clientSessionId
          });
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
            this.sendToClient(session.client.id, frame);
          }
          if (this.sessionsByWire.size === 0) this.attachNext();
          this.dispatchMultiAttaches();
          return;
        }
        if (this.owner) {
          this.owner.attached = false;
          this.sendToClient(this.owner.id, frame);
        }
        this.owner = null;
        clearTimeout(this.releaseTimer);
        this.releaseTimer = undefined;
        this.releasing = false;
        this.attachNext();
        if (!this.owner) this.dispatchMultiAttaches();
        return;
      }
      case "cdp_event": {
        const wireSessionId =
          typeof frame.sessionId === "string" ? frame.sessionId : undefined;
        if (wireSessionId !== undefined) {
          const session = this.sessionsByWire.get(wireSessionId);
          if (session?.attached) {
            this.sendToClient(session.client.id, {
              ...frame,
              sessionId: session.clientSessionId
            });
          }
          return;
        }
        if (this.owner?.attached) this.sendToClient(this.owner.id, frame);
        return;
      }
      default: {
        if (this.owner?.attached) this.sendToClient(this.owner.id, frame);
      }
    }
  }

  /** Clean up state when the active extension WebSocket disconnects. */
  handleExtensionDisconnect(socket: ExtensionWsSocket): void {
    if (socket !== this.extensionSocket) return;
    this.extensionSocket = null;
    this.resetConnectionState("Extension connection closed");
  }

  /** Notify the connected extension whether a newer bundled build is available. */
  notifyUpdate(bundledVersion: string | null): boolean {
    if (!this.isConnected()) return false;
    const normalized =
      typeof bundledVersion === "string" && bundledVersion.trim().length > 0
        ? bundledVersion.trim()
        : null;
    return this.toExtension({
      kind: "update_available",
      bundledVersion: normalized
    });
  }

  /** Create an in-process {@link ExtensionChannel} routed through this hub. */
  createChannel(): ExtensionChannel {
    const client: HubClient = {
      id: this.nextClientId++,
      attached: false,
      wireSessionId: null,
      closed: false,
      handler: null,
      pending: []
    };
    this.clients.set(client.id, client);

    return {
      send: (frame: ExtensionHostToExtFrame): void => {
        if (client.closed) return;
        this.fromClient(client, frame);
      },
      onMessage: (cb: (frame: ExtensionFrame) => void): void => {
        client.handler = cb;
        if (client.pending.length > 0) {
          for (const queued of client.pending.splice(0)) {
            if (client.closed) break;
            cb(queued);
          }
        }
      },
      setBusy: (): void => undefined,
      close: (): void => {
        if (client.closed) return;
        client.closed = true;
        client.handler = null;
        client.pending.length = 0;
        this.onClientGone(client);
      }
    };
  }

  /** Close any attached extension socket and clear all active clients/timers. */
  close(): void {
    const socket = this.extensionSocket;
    this.extensionSocket = null;
    this.resetConnectionState("Extension hub closed");
    if (socket) {
      try {
        socket.close(1001, "Server shutting down");
      } catch {
        // Ignore close errors during shutdown.
      }
    }
    this.clients.clear();
  }

  private resetConnectionState(reason: string): void {
    this.connectedVersion = null;
    this.protocolVersion = null;
    this.capabilities = [];
    this.multiSessionSupport = "unknown";
    this.probeSessionId = null;
    this.releasing = false;
    clearTimeout(this.releaseTimer);
    this.releaseTimer = undefined;

    const affectedClients = new Set<HubClient>();
    if (this.owner) {
      affectedClients.add(this.owner);
      this.owner.attached = false;
      this.owner = null;
    }
    for (const entry of this.waiting.splice(0)) {
      affectedClients.add(entry.client);
    }
    for (const session of this.sessionsByWire.values()) {
      clearTimeout(session.releaseTimer);
      session.client.wireSessionId = null;
      session.client.attached = false;
      affectedClients.add(session.client);
    }
    this.sessionsByWire.clear();
    for (const entry of this.pendingMultiAttaches.splice(0)) {
      affectedClients.add(entry.client);
    }
    for (const route of this.routes.values()) {
      const client = this.clients.get(route.clientId);
      if (client) affectedClients.add(client);
    }
    this.routes.clear();

    for (const client of affectedClients) {
      this.sendToClient(client.id, { kind: "error", message: reason });
    }
  }

  private fromClient(client: HubClient, frame: ExtensionHostToExtFrame): void {
    if (frame.kind === "ping") {
      this.sendToClient(client.id, { kind: "pong", ts: frame.ts });
      return;
    }
    if (frame.kind === "bridge_status") {
      this.sendToClient(client.id, {
        kind: "bridge_status_result",
        version: this.getConnectedVersion()
      });
      return;
    }
    if (frame.kind === "update_available") {
      this.notifyUpdate(frame.bundledVersion);
      return;
    }
    if (frame.kind === "detach") {
      this.release(client, frame.reason, frame.closeTab === true);
      return;
    }
    if (!this.isConnected()) {
      this.sendToClient(client.id, {
        kind: "error",
        message: BRIDGE_UNAVAILABLE_MESSAGE
      });
      return;
    }

    if (frame.kind === "cdp") {
      this.handleClientCdp(client, frame);
      return;
    }
    if (frame.kind === "attach") {
      const clientSessionId =
        typeof frame.sessionId === "string" && frame.sessionId.length > 0
          ? frame.sessionId
          : null;
      if (clientSessionId && this.multiSessionSupport !== "legacy") {
        if (
          client.wireSessionId !== null ||
          this.pendingMultiAttaches.some((entry) => entry.client === client)
        ) {
          return;
        }
        this.pendingMultiAttaches.push({ client, frame });
        this.dispatchMultiAttaches();
        return;
      }
      if (
        client === this.owner ||
        this.waiting.some((entry) => entry.client === client)
      ) {
        return;
      }
      this.waiting.push({ client, frame });
      this.attachNext();
      return;
    }

    if (client.wireSessionId) {
      const session = this.sessionsByWire.get(client.wireSessionId);
      if (session?.attached) this.toExtension(frame);
    } else if (client === this.owner && client.attached) {
      this.toExtension(frame);
    }
  }

  private handleClientCdp(client: HubClient, frame: CdpCommandFrame): void {
    if (client.wireSessionId) {
      const session = this.sessionsByWire.get(client.wireSessionId);
      if (!session || !session.attached) {
        this.sendToClient(client.id, {
          kind: "cdp_result",
          id: frame.id,
          error: { message: "Client does not own the browser tab" }
        });
        return;
      }
      const routeId = this.nextRouteId++;
      this.routes.set(routeId, { clientId: client.id, id: frame.id });
      this.toExtension({
        ...frame,
        id: routeId,
        sessionId: session.wireSessionId
      });
      return;
    }
    if (client !== this.owner || !client.attached) {
      this.sendToClient(client.id, {
        kind: "cdp_result",
        id: frame.id,
        error: { message: "Client does not own the browser tab" }
      });
      return;
    }
    const routeId = this.nextRouteId++;
    this.routes.set(routeId, { clientId: client.id, id: frame.id });
    this.toExtension({ ...frame, id: routeId });
  }

  private onClientGone(client: HubClient): void {
    this.clients.delete(client.id);
    for (const [routeId, route] of this.routes) {
      if (route.clientId === client.id) this.routes.delete(routeId);
    }
    this.release(client, "Client disconnected");
  }

  private release(client: HubClient, reason?: string, closeTab = false): void {
    for (let i = this.waiting.length - 1; i >= 0; i--) {
      if (this.waiting[i].client === client) this.waiting.splice(i, 1);
    }
    for (let i = this.pendingMultiAttaches.length - 1; i >= 0; i--) {
      if (this.pendingMultiAttaches[i].client === client) {
        this.pendingMultiAttaches.splice(i, 1);
      }
    }
    if (client.wireSessionId) {
      const session = this.sessionsByWire.get(client.wireSessionId);
      if (!session || session.releasing) return;
      session.releasing = true;
      session.attached = false;
      const detach: DetachFrame = {
        kind: "detach",
        sessionId: session.wireSessionId,
        reason
      };
      if (closeTab) detach.closeTab = true;
      this.toExtension(detach);
      session.releaseTimer = setTimeout(() => {
        if (this.sessionsByWire.get(session.wireSessionId) !== session) return;
        this.sessionsByWire.delete(session.wireSessionId);
        if (this.probeSessionId === session.wireSessionId) {
          this.probeSessionId = null;
        }
        session.client.wireSessionId = null;
        if (this.sessionsByWire.size === 0) this.attachNext();
        this.dispatchMultiAttaches();
      }, RELEASE_TIMEOUT_MS);
      session.releaseTimer.unref();
      return;
    }
    if (client !== this.owner || this.releasing) return;
    this.startLegacyRelease(client, reason);
  }

  private startLegacyRelease(client: HubClient, reason?: string): void {
    this.releasing = true;
    client.attached = false;
    this.toExtension({ kind: "detach", reason });
    clearTimeout(this.releaseTimer);
    this.releaseTimer = setTimeout(() => {
      if (this.owner !== client || !this.releasing) return;
      this.releaseTimer = undefined;
      this.owner = null;
      this.releasing = false;
      const message =
        "Browser extension did not acknowledge tab release. Update the NodeTool extension and reconnect it.";
      for (const entry of this.waiting.splice(0)) {
        this.sendToClient(entry.client.id, { kind: "error", message });
      }
      for (const entry of this.pendingMultiAttaches.splice(0)) {
        this.sendToClient(entry.client.id, { kind: "error", message });
      }
    }, RELEASE_TIMEOUT_MS);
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
    if (this.waiting.length > 0) return;
    while (this.pendingMultiAttaches.length > 0) {
      if (this.multiSessionSupport === "unknown" && this.probeSessionId !== null) {
        return;
      }
      const next = this.pendingMultiAttaches.shift()!;
      if (!this.clients.has(next.client.id)) continue;
      const wireSessionId = `s${this.nextSessionSeq++}`;
      const clientSessionId = next.frame.sessionId ?? wireSessionId;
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
      this.toExtension({ ...next.frame, sessionId: wireSessionId });
    }
  }

  private attachNext(): void {
    if (this.owner || this.releasing || this.sessionsByWire.size > 0) return;
    while (this.waiting.length > 0) {
      const next = this.waiting.shift()!;
      if (!this.clients.has(next.client.id)) continue;
      this.owner = next.client;
      if (this.multiSessionSupport === "legacy" && "sessionId" in next.frame) {
        const { sessionId: _ignored, ...legacyFrame } = next.frame;
        this.toExtension(legacyFrame);
      } else {
        this.toExtension(next.frame);
      }
      return;
    }
  }

  private toExtension(frame: ExtensionFrame): boolean {
    if (!this.isConnected() || !this.extensionSocket) return false;
    try {
      this.extensionSocket.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  private sendToClient(clientId: number, frame: ExtensionFrame): void {
    const client = this.clients.get(clientId);
    if (!client || client.closed) return;
    if (client.handler) {
      client.handler(frame);
    } else {
      client.pending.push(frame);
    }
  }
}

let registeredHub: ExtensionWsHub | null = null;

/** Register (or unregister with `null`) the server's active in-process {@link ExtensionWsHub}. */
export function registerExtensionHub(hub: ExtensionWsHub | null): void {
  registeredHub = hub;
}

/** Return the active in-process {@link ExtensionWsHub}, if one is registered. */
export function getRegisteredExtensionHub(): ExtensionWsHub | null {
  return registeredHub;
}
