import { NATIVE_BINARY_MAX_PACKET_BYTES } from "./wasm.js";

export const BROWSER_MP_MAX_QUEUED_PACKETS = 64;
export const BROWSER_MP_MAX_QUEUED_BYTES = 256 * 1024;
export const BROWSER_MP_MAX_WS_BUFFERED_BYTES = 1024 * 1024;
export const BROWSER_MP_DEFAULT_RECONNECT_BASE_MS = 250;
export const BROWSER_MP_DEFAULT_RECONNECT_MAX_MS = 4000;
export const BROWSER_MP_DEFAULT_RECONNECT_GRACE_MS = 30_000;

export const WS_READY_STATE = {
  CONNECTING: 0,
  OPEN: 1,
  CLOSING: 2,
  CLOSED: 3
} as const;

/** Minimal browser/worker WebSocket contract so unit & loopback tests can inject doubles. */
export interface BrowserWebSocketLike {
  binaryType: string;
  readonly readyState: number;
  readonly bufferedAmount?: number;
  send(data: ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: (event: Event) => void): void;
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
  addEventListener(type: "close", listener: (event: CloseEvent) => void): void;
  addEventListener(type: "error", listener: (event: Event) => void): void;
  removeEventListener(type: "open", listener: (event: Event) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
  removeEventListener(type: "close", listener: (event: CloseEvent) => void): void;
  removeEventListener(type: "error", listener: (event: Event) => void): void;
}

export type BrowserTransportState = "idle" | "connecting" | "open" | "reconnecting" | "suspended" | "closed";

export interface BrowserMultiplayerTransportOptions {
  readonly endpoint: string | URL;
  readonly autoReconnect?: boolean;
  readonly reconnectBaseMs?: number;
  readonly reconnectMaxMs?: number;
  readonly reconnectGraceMs?: number;
  readonly maxInboundPackets?: number;
  readonly maxInboundBytes?: number;
  readonly maxPacketBytes?: number;
  readonly maxBufferedAmount?: number;
  readonly createWebSocket?: (url: string) => BrowserWebSocketLike;
  readonly now?: () => number;
  readonly onOpen?: (isReconnect: boolean) => void;
  readonly onClose?: (info: { readonly code: number; readonly reason: string; readonly unexpected: boolean }) => void;
  readonly onError?: (error: Error) => void;
  readonly onPacket?: (packet: Uint8Array) => void;
}

export interface BrowserMultiplayerTransportStats {
  readonly state: BrowserTransportState;
  readonly reconnectAttempts: number;
  readonly inboundQueuedPackets: number;
  readonly inboundQueuedBytes: number;
  readonly packetsReceived: number;
  readonly packetsSent: number;
  readonly bytesReceived: number;
  readonly bytesSent: number;
  readonly droppedInboundPackets: number;
  readonly droppedOutboundPackets: number;
}

/** Validates an explicit multiplayer WebSocket endpoint URL (`ws:` or `wss:` only, no embedded credentials). */
export function validateMultiplayerEndpoint(endpoint: string | URL): URL {
  const raw = typeof endpoint === "string" ? endpoint.trim() : endpoint.toString();
  if (raw.length === 0 || raw.length > 2048) {
    throw new Error("Multiplayer endpoint URL is empty or exceeds maximum length");
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("Invalid multiplayer endpoint URL");
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error("Multiplayer endpoint must use ws:// or wss:// protocol");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("Multiplayer endpoint must not contain embedded credentials");
  }
  return parsed;
}

function defaultCreateWebSocket(url: string): BrowserWebSocketLike {
  const Ctor = (globalThis as { WebSocket?: new (url: string) => BrowserWebSocketLike }).WebSocket;
  if (typeof Ctor !== "function") {
    throw new Error("WebSocket is unavailable in this runtime");
  }
  return new Ctor(url);
}

/**
 * Single-threaded browser/worker binary WebSocket transport for NGMP v1 packets.
 * Moves raw binary frames between WebSocket and WASM `_ng_push_packet`/`_ng_pop_packet`
 * with bounded queues, backpressure protection, suspend/resume, and bounded reconnect backoff.
 * Zero SharedArrayBuffer, zero gameplay logic.
 */
export class BrowserMultiplayerTransport {
  readonly endpointUrl: string;
  private readonly autoReconnect: boolean;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly reconnectGraceMs: number;
  private readonly maxInboundPackets: number;
  private readonly maxInboundBytes: number;
  private readonly maxPacketBytes: number;
  private readonly maxBufferedAmount: number;
  private readonly createWebSocket: (url: string) => BrowserWebSocketLike;
  private readonly now: () => number;
  private readonly onOpenCb: ((isReconnect: boolean) => void) | undefined;
  private readonly onCloseCb: ((info: { readonly code: number; readonly reason: string; readonly unexpected: boolean }) => void) | undefined;
  private readonly onErrorCb: ((error: Error) => void) | undefined;
  private readonly onPacketCb: ((packet: Uint8Array) => void) | undefined;

  private socket: BrowserWebSocketLike | null = null;
  private state: BrowserTransportState = "idle";
  private hasOpenedOnce = false;
  private pendingReconnectOpen = false;
  private disconnectStartedAtMs: number | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private graceDeadlineTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly inboundQueue: Uint8Array[] = [];
  private inboundQueueBytes = 0;
  private packetsReceived = 0;
  private packetsSent = 0;
  private bytesReceived = 0;
  private bytesSent = 0;
  private droppedInboundPackets = 0;
  private droppedOutboundPackets = 0;

  private detachListeners: (() => void) | null = null;

  constructor(options: BrowserMultiplayerTransportOptions) {
    this.endpointUrl = validateMultiplayerEndpoint(options.endpoint).toString();
    this.autoReconnect = options.autoReconnect ?? true;
    this.reconnectBaseMs = options.reconnectBaseMs ?? BROWSER_MP_DEFAULT_RECONNECT_BASE_MS;
    this.reconnectMaxMs = options.reconnectMaxMs ?? BROWSER_MP_DEFAULT_RECONNECT_MAX_MS;
    this.reconnectGraceMs = options.reconnectGraceMs ?? BROWSER_MP_DEFAULT_RECONNECT_GRACE_MS;
    this.maxInboundPackets = options.maxInboundPackets ?? BROWSER_MP_MAX_QUEUED_PACKETS;
    this.maxInboundBytes = options.maxInboundBytes ?? BROWSER_MP_MAX_QUEUED_BYTES;
    this.maxPacketBytes = options.maxPacketBytes ?? NATIVE_BINARY_MAX_PACKET_BYTES;
    this.maxBufferedAmount = options.maxBufferedAmount ?? BROWSER_MP_MAX_WS_BUFFERED_BYTES;
    this.createWebSocket = options.createWebSocket ?? defaultCreateWebSocket;
    this.now = options.now ?? (() => performance.now());
    this.onOpenCb = options.onOpen;
    this.onCloseCb = options.onClose;
    this.onErrorCb = options.onError;
    this.onPacketCb = options.onPacket;
  }

  get currentState(): BrowserTransportState { return this.state; }
  get isOpen(): boolean { return this.state === "open" && this.socket?.readyState === WS_READY_STATE.OPEN; }

  connect(): void {
    if (this.state === "closed") {
      throw new Error("Cannot connect a closed BrowserMultiplayerTransport");
    }
    this.clearReconnectTimers();
    this.pendingReconnectOpen = false;
    this.teardownSocket(true, 1000, "reconnect_override");
    this.clearInboundQueue();
    this.openSocket(false);
  }

  suspend(disconnectSocket: boolean = false): void {
    if (this.state === "closed") { return; }
    this.clearReconnectTimers();
    this.state = "suspended";
    if (disconnectSocket) {
      this.pendingReconnectOpen = false;
      this.teardownSocket(true, 1000, "client_suspended");
      this.clearInboundQueue();
    }
  }

  /**
   * Resumes transport after suspension. Returns true if an existing open socket is reused,
   * or false if a new socket connection (or reconnect handshake) is needed (onOpen(true) will fire).
   */
  resume(): boolean {
    if (this.state === "closed") { return false; }
    this.clearReconnectTimers();
    if (this.socket && this.socket.readyState === WS_READY_STATE.OPEN) {
      this.state = "open";
      if (this.pendingReconnectOpen) {
        this.pendingReconnectOpen = false;
        this.onOpenCb?.(true);
        return false;
      }
      return true;
    }
    if (this.socket && this.socket.readyState === WS_READY_STATE.CONNECTING) {
      this.state = this.hasOpenedOnce ? "reconnecting" : "connecting";
      if (this.disconnectStartedAtMs === null) {
        this.disconnectStartedAtMs = this.now();
      }
      this.armGraceDeadlineTimer();
      return false;
    }
    this.pendingReconnectOpen = false;
    this.teardownSocket(true, 1000, "resume_reconnect");
    this.clearInboundQueue();
    this.disconnectStartedAtMs = this.now();
    this.reconnectAttempts = 0;
    this.openSocket(this.hasOpenedOnce);
    return false;
  }

  /** Closes a failed active/reconnected socket with a valid code and schedules bounded retry if enabled. */
  retrySocket(code: number = 3001, reason: string = "mp_resume_failed"): void {
    if (this.state === "closed") { return; }
    this.clearReconnectTimers();
    this.pendingReconnectOpen = false;
    this.teardownSocket(true, code, reason);
    this.clearInboundQueue();
    if (this.state === "suspended") { return; }
    if (this.autoReconnect) {
      this.scheduleReconnect();
    } else {
      this.state = "idle";
    }
  }

  close(code: number = 1000, reason: string = "client_closed"): void {
    if (this.state === "closed") { return; }
    this.state = "closed";
    this.pendingReconnectOpen = false;
    this.clearReconnectTimers();
    this.teardownSocket(true, code, reason);
    this.clearInboundQueue();
  }

  /**
   * Drains bounded queued inbound binary packets into the WASM bridge (`_ng_push_packet`).
   * Peeks before shifting and stops cleanly on backpressure so overflow packets retain strict
   * FIFO order until the next poll frees WASM queue capacity.
   */
  drainInbound(pushPacket: (packet: Uint8Array) => void, maxPackets: number = this.maxInboundPackets): number {
    let drained = 0;
    while (drained < maxPackets && this.inboundQueue.length > 0) {
      const next = this.inboundQueue[0]!;
      try {
        pushPacket(next);
      } catch {
        break;
      }
      this.inboundQueue.shift();
      this.inboundQueueBytes -= next.byteLength;
      drained += 1;
    }
    return drained;
  }

  /** Drains WASM outbound packets (`_ng_pop_packet`) and writes binary frames to WebSocket. */
  flushOutbound(popPacket: () => ArrayBuffer | null, maxPackets: number = BROWSER_MP_MAX_QUEUED_PACKETS): number {
    if (!this.isOpen || !this.socket) { return 0; }
    let sent = 0;
    while (sent < maxPackets) {
      const buffered = this.socket.bufferedAmount ?? 0;
      if (buffered >= this.maxBufferedAmount) {
        this.droppedOutboundPackets += 1;
        break;
      }
      const packet = popPacket();
      if (!packet) { break; }
      if (packet.byteLength < 1 || packet.byteLength > this.maxPacketBytes) {
        this.droppedOutboundPackets += 1;
        continue;
      }
      try {
        this.socket.send(packet);
        this.packetsSent += 1;
        this.bytesSent += packet.byteLength;
        sent += 1;
      } catch (error) {
        this.droppedOutboundPackets += 1;
        this.onErrorCb?.(error instanceof Error ? error : new Error(String(error)));
        break;
      }
    }
    return sent;
  }

  stats(): BrowserMultiplayerTransportStats {
    return {
      state: this.state,
      reconnectAttempts: this.reconnectAttempts,
      inboundQueuedPackets: this.inboundQueue.length,
      inboundQueuedBytes: this.inboundQueueBytes,
      packetsReceived: this.packetsReceived,
      packetsSent: this.packetsSent,
      bytesReceived: this.bytesReceived,
      bytesSent: this.bytesSent,
      droppedInboundPackets: this.droppedInboundPackets,
      droppedOutboundPackets: this.droppedOutboundPackets
    };
  }

  private openSocket(isReconnect: boolean): void {
    if (this.socket) {
      this.teardownSocket(true, 1000, "socket_replaced");
    }
    this.clearInboundQueue();
    if (isReconnect && this.disconnectStartedAtMs !== null && this.remainingGraceMs() <= 0) {
      this.expireReconnectGrace();
      return;
    }
    this.state = isReconnect ? "reconnecting" : "connecting";
    const socket = this.createWebSocket(this.endpointUrl);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    if (isReconnect && this.disconnectStartedAtMs !== null) {
      this.armGraceDeadlineTimer();
    }

    const handleOpen = (): void => {
      if (this.socket !== socket || this.state === "closed") { return; }
      this.clearGraceDeadlineTimer();
      const wasReconnect = this.hasOpenedOnce || isReconnect;
      this.hasOpenedOnce = true;
      this.disconnectStartedAtMs = null;
      this.reconnectAttempts = 0;
      if (this.state === "suspended") {
        this.pendingReconnectOpen = wasReconnect;
        return;
      }
      this.pendingReconnectOpen = false;
      this.state = "open";
      this.onOpenCb?.(wasReconnect);
    };

    const handleMessage = (event: MessageEvent<unknown>): void => {
      if (this.socket !== socket || this.state === "closed") { return; }
      const data = event.data;
      if (data instanceof ArrayBuffer) {
        this.acceptInboundBytes(new Uint8Array(data));
        return;
      }
      if (ArrayBuffer.isView(data)) {
        this.acceptInboundBytes(new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice());
        return;
      }
      if (typeof Blob !== "undefined" && data instanceof Blob) {
        void data.arrayBuffer().then((buf) => {
          if (this.socket === socket && this.state !== "closed") {
            this.acceptInboundBytes(new Uint8Array(buf));
          }
        }).catch((error: unknown) => {
          this.onErrorCb?.(error instanceof Error ? error : new Error(String(error)));
        });
        return;
      }
      // Text frames are rejected by NGMP v1 binary framing.
      this.droppedInboundPackets += 1;
    };

    const handleError = (): void => {
      if (this.socket !== socket || this.state === "closed") { return; }
      this.onErrorCb?.(new Error("Multiplayer WebSocket transport error"));
    };

    const handleClose = (event: CloseEvent): void => {
      if (this.socket !== socket) { return; }
      this.clearGraceDeadlineTimer();
      this.detachSocketListeners();
      this.socket = null;
      this.pendingReconnectOpen = false;
      this.clearInboundQueue();
      const code = typeof event?.code === "number" ? event.code : 1006;
      const reason = typeof event?.reason === "string" ? event.reason : "";
      const unexpected = this.state !== "closed" && this.state !== "suspended";
      this.onCloseCb?.({ code, reason, unexpected });
      if (unexpected && this.autoReconnect) {
        this.scheduleReconnect();
      } else if (unexpected) {
        this.state = "idle";
      }
    };

    socket.addEventListener("open", handleOpen);
    socket.addEventListener("message", handleMessage);
    socket.addEventListener("error", handleError);
    socket.addEventListener("close", handleClose);
    this.detachListeners = () => {
      socket.removeEventListener("open", handleOpen);
      socket.removeEventListener("message", handleMessage);
      socket.removeEventListener("error", handleError);
      socket.removeEventListener("close", handleClose);
    };
  }

  private acceptInboundBytes(bytes: Uint8Array): void {
    if (bytes.byteLength < 1 || bytes.byteLength > this.maxPacketBytes) {
      this.droppedInboundPackets += 1;
      return;
    }
    this.packetsReceived += 1;
    this.bytesReceived += bytes.byteLength;
    if (this.onPacketCb && this.inboundQueue.length === 0) {
      try {
        this.onPacketCb(bytes);
        return;
      } catch {
        // Fall through to bounded queue if direct push fails (e.g. queue temporarily full).
      }
    }
    if (this.inboundQueue.length >= this.maxInboundPackets ||
        bytes.byteLength > this.maxInboundBytes - this.inboundQueueBytes) {
      this.droppedInboundPackets += 1;
      return;
    }
    this.inboundQueue.push(bytes);
    this.inboundQueueBytes += bytes.byteLength;
  }

  private remainingGraceMs(nowMs: number = this.now()): number {
    if (this.disconnectStartedAtMs === null) {
      return this.reconnectGraceMs;
    }
    return this.reconnectGraceMs - (nowMs - this.disconnectStartedAtMs);
  }

  private expireReconnectGrace(): void {
    this.clearReconnectTimers();
    this.pendingReconnectOpen = false;
    this.teardownSocket(true, 3005, "reconnect_grace_expired");
    this.clearInboundQueue();
    if (this.state === "closed" || this.state === "suspended") { return; }
    this.state = "idle";
    this.onErrorCb?.(new Error("Multiplayer reconnect grace period expired"));
  }

  private armGraceDeadlineTimer(): void {
    this.clearGraceDeadlineTimer();
    const remaining = this.remainingGraceMs();
    if (remaining <= 0) {
      this.expireReconnectGrace();
      return;
    }
    this.graceDeadlineTimer = setTimeout(() => {
      this.graceDeadlineTimer = null;
      if (this.state !== "reconnecting") { return; }
      if (this.remainingGraceMs() <= 0) {
        this.expireReconnectGrace();
      }
    }, remaining);
  }

  private scheduleReconnect(): void {
    if (this.state === "closed" || this.state === "suspended") { return; }
    const nowMs = this.now();
    if (this.disconnectStartedAtMs === null) {
      this.disconnectStartedAtMs = nowMs;
    }
    const remaining = this.remainingGraceMs(nowMs);
    if (remaining <= 0) {
      this.expireReconnectGrace();
      return;
    }
    this.state = "reconnecting";
    const rawDelayMs = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * Math.pow(2, this.reconnectAttempts));
    const delayMs = Math.min(rawDelayMs, remaining);
    this.reconnectAttempts += 1;
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.state !== "reconnecting") { return; }
      if (this.remainingGraceMs() <= 0) {
        this.expireReconnectGrace();
        return;
      }
      this.openSocket(true);
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearGraceDeadlineTimer(): void {
    if (this.graceDeadlineTimer !== null) {
      clearTimeout(this.graceDeadlineTimer);
      this.graceDeadlineTimer = null;
    }
  }

  private clearReconnectTimers(): void {
    this.clearReconnectTimer();
    this.clearGraceDeadlineTimer();
  }

  private clearInboundQueue(): void {
    this.inboundQueue.length = 0;
    this.inboundQueueBytes = 0;
  }

  private detachSocketListeners(): void {
    this.detachListeners?.();
    this.detachListeners = null;
  }

  private teardownSocket(sendClose: boolean, code: number = 1000, reason: string = ""): void {
    const socket = this.socket;
    this.detachSocketListeners();
    this.socket = null;
    if (socket && sendClose && (socket.readyState === WS_READY_STATE.CONNECTING || socket.readyState === WS_READY_STATE.OPEN)) {
      const safeCode = code === 1000 || (Number.isInteger(code) && code >= 3000 && code <= 4999) ? code : 1000;
      const safeReason = reason.slice(0, 123);
      try {
        socket.close(safeCode, safeReason);
      } catch {
        try {
          socket.close();
        } catch {
          /* Ignore already-closing socket errors. */
        }
      }
    }
  }
}
