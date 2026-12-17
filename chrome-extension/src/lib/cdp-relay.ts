/**
 * CDP relay: direct MV3 WebSocket conduit between Chrome and a local NodeTool
 * server (`ws://127.0.0.1:<port>/ws/extension?token=...`).
 *
 * Bridges JSON wire frames to the `chrome.debugger` API:
 *
 *   host {kind:"cdp"}        -> chrome.debugger.sendCommand -> {kind:"cdp_result"}
 *   chrome.debugger.onEvent  -> {kind:"cdp_event"}                       host
 *   host {kind:"attach"}     -> chrome.debugger.attach     -> {kind:"attached"}
 *   host {kind:"detach"}     -> chrome.debugger.detach      (+ {kind:"detach"})
 *   host {kind:"ping"}       -> {kind:"pong"}
 *   chrome.debugger.onDetach -> {kind:"error"} (fatal) + teardown
 *
 * The relay never originates CDP commands; it is a pure conduit.
 */

import {
  type AttachFrame,
  type AttachedFrame,
  type CdpEventFrame,
  type CdpResultFrame,
  type DetachFrame,
  type ErrorFrame,
  type ExtensionExtToHostFrame,
  type ExtensionFrame,
  type HelloFrame,
  type PingFrame,
  type PongFrame,
  parseExtensionFrame,
} from "./protocol.js";
import {
  type PairingConfig,
  loadAvailableVersion,
  loadPairingConfig,
  saveAvailableVersion,
  savePairingConfig,
} from "./settings.js";

/** One host-owned multi-session debugger attachment. */
interface RelaySession {
  sessionId: string;
  tabId: number;
  createdByHost: boolean;
}

/** How long a newly created background tab has to commit an attachable URL. */
const CREATED_TAB_READY_TIMEOUT_MS = 15_000;

/** CDP protocol version requested when attaching the debugger. */
const CDP_PROTOCOL_VERSION = "1.3";

/** WebSocket wire protocol revision advertised in `hello`. */
export const EXTENSION_PROTOCOL_VERSION = 2;

/** Base capabilities always advertised in `hello`. */
export const EXTENSION_CAPABILITIES = ["cdp", "multi-session"] as const;

/** Whether Chrome's tab grouping APIs (`tabGroups` permission) are available. */
function supportsTabGroups(): boolean {
  return (
    typeof chrome.tabs?.group === "function" &&
    typeof chrome.tabGroups?.query === "function"
  );
}

/** Dynamic capabilities advertised in `hello` based on active Chrome APIs. */
export function currentExtensionCapabilities(): string[] {
  const capabilities: string[] = [...EXTENSION_CAPABILITIES];
  if (supportsTabGroups()) {
    capabilities.push("tab-groups");
  }
  return capabilities;
}

/** Tab group title and color for NodeTool-managed provider/batch tabs. */
export const NODETOOL_TAB_GROUP_TITLE = "NodeTool";
export const NODETOOL_TAB_GROUP_COLOR: chrome.tabGroups.ColorEnum = "cyan";

/** Server close codes that stop automatic reconnection until re-paired. */
export const WS_CLOSE_UNAUTHORIZED = 4001;
export const WS_CLOSE_FORBIDDEN = 4003;

/** Standard WebSocket.OPEN numeric state (safe even under minimal stubs). */
const WS_READY_STATE_OPEN = 1;
const WS_READY_STATE_CONNECTING = 0;

/** Connection lifecycle for the popup to render. */
export type RelayConnectionState =
  | "unpaired"
  | "disconnected"
  | "connecting"
  | "connected"
  | "auth_error"
  | "error";

/** A snapshot of relay state for the popup and external status queries. */
export interface RelayStatus {
  connection: RelayConnectionState;
  /** Whether a validated localhost WebSocket URL and pairing token are stored. */
  paired: boolean;
  /** Configured local WebSocket URL when paired, otherwise null. */
  wsUrl: string | null;
  /** Primary attached tab id (user/legacy tab or first active session), or null. */
  attachedTabId: number | null;
  /** All currently attached Chrome tab ids across single-tab and multi-session relays. */
  attachedTabIds: number[];
  /** Last error message, if any. */
  lastError: string | null;
  /** Manifest version of the running extension, when available. */
  version?: string | null;
  /** Newer bundled version reported by the NodeTool host, or null when up to date. */
  availableVersion?: string | null;
}

const UPDATE_BADGE_TEXT = "!";
const UPDATE_BADGE_COLOR = "#D97706";

export function readManifestVersion(): string | null {
  try {
    const raw = chrome.runtime.getManifest?.()?.version;
    return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
  } catch {
    return null;
  }
}

function compareVersions(a: string, b: string): number {
  const toParts = (v: string): number[] =>
    v
      .trim()
      .replace(/^v/i, "")
      .split("-")[0]!
      .split(".")
      .map((part) => {
        const n = Number.parseInt(part, 10);
        return Number.isFinite(n) && n >= 0 ? n : 0;
      });
  const left = toParts(a);
  const right = toParts(b);
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i++) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    if (l < r) return -1;
    if (l > r) return 1;
  }
  return 0;
}

function updateActionBadge(availableVersion: string | null): void {
  const action = chrome.action;
  if (!action) return;
  try {
    if (availableVersion) {
      void action.setBadgeText?.({ text: UPDATE_BADGE_TEXT });
      void action.setBadgeBackgroundColor?.({ color: UPDATE_BADGE_COLOR });
    } else {
      void action.setBadgeText?.({ text: "" });
    }
  } catch {
    // Ignore badge API unavailability in tests or restricted contexts.
  }
}

/** Reconnect backoff bounds (ms). */
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

/** Keepalive alarm name and period (~25s, under Chrome MV3's 30s idle cutoff). */
const KEEPALIVE_ALARM = "nodetool-cdp-keepalive";
const KEEPALIVE_PERIOD_MINUTES = 25 / 60;

type StatusListener = (status: RelayStatus) => void;

/**
 * Singleton relay. The service worker constructs exactly one of these.
 */
export class CdpRelay {
  private socket: WebSocket | null = null;
  private socketGeneration = 0;
  private pairing: PairingConfig | null = null;
  private connection: RelayConnectionState = "unpaired";
  private attachedTabId: number | null = null;
  private hostOwnsTab = false;
  private readonly sessions = new Map<string, RelaySession>();
  private readonly hostCreatedTabIds = new Set<number>();
  private readonly tabGroupLocks = new Map<number, Promise<void>>();
  private controlQueue: Promise<void> = Promise.resolve();
  private lastError: string | null = null;
  private availableVersion: string | null = null;
  private reconnectDelay = RECONNECT_MIN_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private readonly statusListeners = new Set<StatusListener>();

  /**
   * The `chrome.debugger` onEvent/onDetach handlers are bound once and kept so
   * they stay registered for the service worker's lifetime.
   */
  private readonly onDebuggerEvent: Parameters<
    typeof chrome.debugger.onEvent.addListener
  >[0] = (source, method, params): void => {
    if (source.tabId === this.attachedTabId) {
      const frame: CdpEventFrame = {
        kind: "cdp_event",
        method,
        params: (params ?? {}) as Record<string, unknown>,
      };
      this.send(frame);
      return;
    }
    const session = this.sessionByTabId(source.tabId);
    if (!session) {
      return;
    }
    const frame: CdpEventFrame = {
      kind: "cdp_event",
      sessionId: session.sessionId,
      method,
      params: (params ?? {}) as Record<string, unknown>,
    };
    this.send(frame);
  };

  private readonly onDebuggerDetach = (
    source: chrome.debugger.Debuggee,
    reason: string,
  ): void => {
    if (source.tabId === this.attachedTabId) {
      this.attachedTabId = null;
      this.hostOwnsTab = false;
      this.sendFatal(`Debugger detached: ${reason}`);
      this.emitStatus();
      return;
    }
    const session = this.sessionByTabId(source.tabId);
    if (!session) {
      return;
    }
    this.sessions.delete(session.sessionId);
    this.send<ErrorFrame>({
      kind: "error",
      sessionId: session.sessionId,
      message: `Debugger detached: ${reason}`,
    });
    this.emitStatus();
  };

  /**
   * Initialize listeners, load saved pairing settings, and connect when paired.
   * Idempotent: safe to call from top-level boot, `onInstalled`, and `onStartup`.
   */
  async start(): Promise<void> {
    this.ensureInitialized();
    try {
      const stored = await loadPairingConfig();
      this.pairing = stored;
    } catch {
      this.pairing = null;
    }
    if (!this.pairing) {
      this.cancelReconnect();
      this.lastError = null;
      this.setConnection("unpaired");
      return;
    }
    if (this.connection === "auth_error") {
      return;
    }
    this.connect();
  }

  /**
   * Save validated pairing credentials and immediately open (or replace) the
   * local WebSocket connection.
   */
  async pair(wsUrl: string, token: string): Promise<RelayStatus> {
    this.ensureInitialized();
    const config = await savePairingConfig(wsUrl, token);
    this.pairing = config;
    this.cancelReconnect();
    this.reconnectDelay = RECONNECT_MIN_MS;
    this.lastError = null;
    this.closeActiveSocket("Re-pairing");
    this.connect();
    return this.getStatus();
  }

  /** Current status snapshot. */
  getStatus(): RelayStatus {
    const tabIds = Array.from(this.activeTabIds());
    const firstSessionTab = this.sessions.values().next().value?.tabId ?? null;
    return {
      connection: this.connection,
      paired: this.pairing !== null,
      wsUrl: this.pairing?.wsUrl ?? null,
      attachedTabId: this.attachedTabId ?? firstSessionTab,
      attachedTabIds: tabIds,
      lastError: this.lastError,
      version: readManifestVersion(),
      availableVersion: this.availableVersion,
    };
  }

  /** Subscribe to status changes; returns an unsubscribe fn. */
  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.getStatus());
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  /**
   * Attach the debugger to the currently active tab. Driven by an explicit
   * user gesture in the popup. Resolves to the attached tab id.
   */
  async attachActiveTab(): Promise<number> {
    if (this.hostOwnsTab || this.sessions.size > 0) {
      throw new Error(
        "A browser client owns the tab. Stop its request before attaching another tab.",
      );
    }
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (!tab?.id) {
      throw new Error("No active tab to attach to.");
    }
    const reason = attachBlockReason(tab.url);
    if (reason) {
      throw new Error(
        `Cannot attach to the active tab: ${reason} Switch to a normal web page, then attach again.`,
      );
    }
    if (this.hostOwnsTab || this.sessions.size > 0) {
      throw new Error(
        "A browser client owns the tab. Stop its request before attaching another tab.",
      );
    }
    await this.attachTab(tab.id);
    return tab.id;
  }

  /** Detach the debugger from the current tab (and any multi-session tabs), if attached. */
  async detach(reason = "User detached"): Promise<void> {
    this.hostOwnsTab = false;
    await this.teardownDebugger(reason, true);
    for (const session of [...this.sessions.values()]) {
      await this.teardownSession(session.sessionId, reason, true, false);
    }
    this.emitStatus();
  }

  /**
   * Handle the 25s MV3 keepalive alarm: send a `{kind:"ping", ts}` heartbeat
   * when connected, reconnect when paired and dropped, and stay silent when
   * unpaired or rejected with an auth error.
   */
  handleKeepalive(): void {
    if (!this.pairing) {
      return;
    }
    if (this.connection === "auth_error") {
      return;
    }
    if (
      this.connection === "connected" &&
      this.socket &&
      this.socket.readyState === WS_READY_STATE_OPEN
    ) {
      this.send<PingFrame>({ kind: "ping", ts: Date.now() });
      return;
    }
    if (this.connection === "disconnected" || this.connection === "error") {
      this.connect();
    }
  }

  private ensureInitialized(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    chrome.debugger.onEvent.addListener(this.onDebuggerEvent);
    chrome.debugger.onDetach.addListener(this.onDebuggerDetach);
    chrome.tabs.onRemoved?.addListener((tabId) => {
      this.hostCreatedTabIds.delete(tabId);
    });
    this.ensureKeepalive();
    void this.restoreAvailableVersion();
  }

  private closeActiveSocket(reason: string): void {
    const existing = this.socket;
    this.socket = null;
    this.socketGeneration += 1;
    if (existing) {
      try {
        existing.close(1000, reason);
      } catch {
        // Ignore close errors on already-closed sockets.
      }
    }
  }

  private connect(): void {
    if (!this.pairing) {
      this.setConnection("unpaired");
      return;
    }
    if (
      this.socket &&
      (this.socket.readyState === WS_READY_STATE_CONNECTING ||
        this.socket.readyState === WS_READY_STATE_OPEN)
    ) {
      return;
    }
    this.cancelReconnect();
    this.setConnection("connecting");

    const wsTarget = `${this.pairing.wsUrl}?token=${encodeURIComponent(this.pairing.token)}`;
    let socket: WebSocket;
    try {
      socket = new WebSocket(wsTarget);
    } catch (err) {
      this.lastError = errorMessage(err);
      this.setConnection("error");
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    const expectedGeneration = ++this.socketGeneration;

    socket.addEventListener("open", () => {
      if (this.socket !== socket || this.socketGeneration !== expectedGeneration) {
        return;
      }
      this.reconnectDelay = RECONNECT_MIN_MS;
      this.lastError = null;
      const manifestVersion = readManifestVersion();
      if (manifestVersion) {
        this.send<HelloFrame>({
          kind: "hello",
          version: manifestVersion,
          protocolVersion: EXTENSION_PROTOCOL_VERSION,
          capabilities: currentExtensionCapabilities(),
        });
      }
      this.setConnection("connected");
    });

    socket.addEventListener("message", (event: MessageEvent) => {
      if (this.socket !== socket || this.socketGeneration !== expectedGeneration) {
        return;
      }
      if (typeof event.data !== "string") {
        return;
      }
      const frame = parseExtensionFrame(event.data);
      if (!frame) {
        return;
      }
      if (frame.kind === "attach" || frame.kind === "detach") {
        this.controlQueue = this.controlQueue
          .then(() => {
            if (
              this.socket !== socket ||
              this.socketGeneration !== expectedGeneration
            ) {
              return;
            }
            return this.handleMessage(frame, expectedGeneration);
          })
          .catch((error) => {
            if (
              this.socket !== socket ||
              this.socketGeneration !== expectedGeneration
            ) {
              return;
            }
            if (frame.sessionId) {
              this.send<ErrorFrame>({
                kind: "error",
                sessionId: frame.sessionId,
                message: errorMessage(error),
              });
            } else {
              this.sendFatal(errorMessage(error));
            }
          });
      } else {
        void this.handleMessage(frame, expectedGeneration);
      }
    });

    socket.addEventListener("error", () => {
      // Browser WebSockets always follow `error` with `close`; teardown and
      // backoff run in the `close` listener to avoid duplicate transitions.
    });

    socket.addEventListener("close", (event: CloseEvent) => {
      if (this.socket !== socket || this.socketGeneration !== expectedGeneration) {
        return;
      }
      this.socket = null;
      this.socketGeneration += 1;

      if (this.hostOwnsTab) {
        this.hostOwnsTab = false;
        void this.teardownDebugger("WebSocket disconnected", false);
      }
      for (const session of [...this.sessions.values()]) {
        void this.teardownSession(
          session.sessionId,
          "WebSocket disconnected",
          false,
          false,
        );
      }

      if (
        event.code === WS_CLOSE_UNAUTHORIZED ||
        event.code === WS_CLOSE_FORBIDDEN
      ) {
        this.cancelReconnect();
        const defaultReason =
          event.code === WS_CLOSE_UNAUTHORIZED
            ? "Pairing token rejected by NodeTool. Re-pair from NodeTool Settings."
            : "NodeTool refused the extension connection. Re-pair with your local server.";
        this.lastError = event.reason?.trim() ? event.reason.trim() : defaultReason;
        this.setConnection("auth_error");
        return;
      }

      this.lastError = event.reason?.trim() ? event.reason.trim() : null;
      if (!this.pairing) {
        this.setConnection("unpaired");
        return;
      }
      this.setConnection("disconnected");
      this.scheduleReconnect();
    });
  }

  private async restoreAvailableVersion(): Promise<void> {
    try {
      const stored = await loadAvailableVersion();
      if (!stored) return;
      const current = readManifestVersion();
      if (current && compareVersions(current, stored) >= 0) {
        this.applyAvailableVersion(null);
        return;
      }
      this.availableVersion = stored;
      updateActionBadge(stored);
      this.emitStatus();
    } catch {
      // Storage unavailable in minimal test stubs.
    }
  }

  private applyAvailableVersion(rawVersion: string | null): void {
    const candidate =
      typeof rawVersion === "string" && rawVersion.trim().length > 0
        ? rawVersion.trim()
        : null;
    const current = readManifestVersion();
    const next =
      candidate && current && compareVersions(current, candidate) >= 0
        ? null
        : candidate;
    this.availableVersion = next;
    updateActionBadge(next);
    void saveAvailableVersion(next).catch(() => undefined);
    this.emitStatus();
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (!this.pairing || this.connection === "auth_error") {
      return;
    }
    if (this.reconnectTimer !== null) {
      return;
    }
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private async handleMessage(
    frame: ExtensionFrame,
    expectedGeneration: number,
  ): Promise<void> {
    if (this.socketGeneration !== expectedGeneration) {
      return;
    }
    switch (frame.kind) {
      case "cdp":
        await this.handleCdpCommand(
          frame.id,
          frame.method,
          frame.params,
          frame.sessionId,
          expectedGeneration,
        );
        break;
      case "attach":
        if (frame.sessionId) {
          await this.handleSessionAttachRequest(frame, expectedGeneration);
        } else {
          this.hostOwnsTab = true;
          await this.handleAttachRequest(frame, expectedGeneration);
        }
        break;
      case "detach":
        if (frame.sessionId) {
          await this.teardownSession(
            frame.sessionId,
            frame.reason ?? "Host detached",
            true,
            frame.closeTab === true,
          );
          this.emitStatus();
        } else {
          this.hostOwnsTab = false;
          await this.teardownDebugger(frame.reason ?? "Host detached", false);
          this.send<DetachFrame>({
            kind: "detach",
            reason: frame.reason ?? "Host detached",
          });
          this.emitStatus();
        }
        break;
      case "ping":
        this.send<PongFrame>({ kind: "pong", ts: frame.ts });
        break;
      case "pong":
        break;
      case "update_available":
        this.applyAvailableVersion(frame.bundledVersion);
        break;
      default:
        break;
    }
  }

  private async handleCdpCommand(
    id: number,
    method: string,
    params: Record<string, unknown> | undefined,
    sessionId?: string,
    expectedGeneration?: number,
  ): Promise<void> {
    const tabId = sessionId
      ? (this.sessions.get(sessionId)?.tabId ?? null)
      : this.attachedTabId;
    if (tabId === null) {
      if (
        expectedGeneration !== undefined &&
        this.socketGeneration !== expectedGeneration
      ) {
        return;
      }
      const frame: CdpResultFrame = {
        kind: "cdp_result",
        id,
        error: { message: "Debugger is not attached to any tab." },
      };
      if (sessionId) frame.sessionId = sessionId;
      this.send<CdpResultFrame>(frame);
      return;
    }
    try {
      let result: unknown;
      if (method === "Page.bringToFront") {
        // Activate only the tab inside its Chrome window so Chrome delivers
        // trusted CDP input without raising or focusing Chrome's OS window.
        await chrome.tabs.update?.(tabId, { active: true });
        result = {};
      } else {
        result = await chrome.debugger.sendCommand(
          { tabId },
          method,
          params ?? {},
        );
      }
      if (
        expectedGeneration !== undefined &&
        this.socketGeneration !== expectedGeneration
      ) {
        return;
      }
      const frame: CdpResultFrame = {
        kind: "cdp_result",
        id,
        result: (result ?? {}) as Record<string, unknown>,
      };
      if (sessionId) frame.sessionId = sessionId;
      this.send<CdpResultFrame>(frame);
    } catch (err) {
      if (
        expectedGeneration !== undefined &&
        this.socketGeneration !== expectedGeneration
      ) {
        return;
      }
      const frame: CdpResultFrame = {
        kind: "cdp_result",
        id,
        error: { message: errorMessage(err) },
      };
      if (sessionId) frame.sessionId = sessionId;
      this.send<CdpResultFrame>(frame);
    }
  }

  private sessionByTabId(tabId: number | undefined): RelaySession | null {
    if (tabId === undefined) return null;
    for (const session of this.sessions.values()) {
      if (session.tabId === tabId) return session;
    }
    return null;
  }

  private activeTabIds(exceptSessionId?: string): Set<number> {
    const used = new Set<number>();
    if (this.attachedTabId !== null) used.add(this.attachedTabId);
    for (const session of this.sessions.values()) {
      if (session.sessionId !== exceptSessionId) used.add(session.tabId);
    }
    return used;
  }

  /**
   * Place a NodeTool-managed tab into this window's `"NodeTool"` tab group.
   *
   * Serialized per Chrome window so concurrent batch attaches never create
   * duplicate `"NodeTool"` groups. Strictly best-effort: skips pinned tabs and
   * tabs that already belong to a user tab group, and never throws.
   */
  async ensureTabInNodeToolGroup(tabId: number): Promise<void> {
    if (!supportsTabGroups()) {
      console.warn(
        "[nodetool] tab group skipped: chrome.tabGroups API unavailable",
        { tabId },
      );
      return;
    }
    let initialTab: chrome.tabs.Tab;
    try {
      initialTab = await chrome.tabs.get(tabId);
    } catch {
      return;
    }
    const windowId = initialTab.windowId;
    if (typeof windowId !== "number" || !this.canGroupTab(initialTab)) {
      return;
    }

    const previous = this.tabGroupLocks.get(windowId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queued = previous.then(() => next);
    this.tabGroupLocks.set(windowId, queued);

    await previous;
    try {
      const currentTab = await chrome.tabs.get(tabId);
      if (currentTab.windowId !== windowId || !this.canGroupTab(currentTab)) {
        return;
      }
      const existingGroups = await chrome.tabGroups.query({
        windowId,
        title: NODETOOL_TAB_GROUP_TITLE,
      });
      const existing = existingGroups[0];
      if (existing) {
        await chrome.tabs.group({
          groupId: existing.id,
          tabIds: [tabId],
        });
      } else {
        const groupId = await chrome.tabs.group({
          createProperties: { windowId },
          tabIds: [tabId],
        });
        if (typeof chrome.tabGroups.update === "function") {
          await chrome.tabGroups.update(groupId, {
            title: NODETOOL_TAB_GROUP_TITLE,
            color: NODETOOL_TAB_GROUP_COLOR,
          });
        }
      }
    } catch (err) {
      // Grouping is best-effort and must never break tab creation or attach.
      console.warn("[nodetool] tab group failed", {
        tabId,
        windowId,
        error: errorMessage(err),
      });
    } finally {
      release();
      if (this.tabGroupLocks.get(windowId) === queued) {
        this.tabGroupLocks.delete(windowId);
      }
    }
  }

  private canGroupTab(tab: chrome.tabs.Tab): boolean {
    if (tab.pinned === true) {
      return false;
    }
    const noneGroupId = chrome.tabGroups?.TAB_GROUP_ID_NONE ?? -1;
    if (typeof tab.groupId === "number" && tab.groupId !== noneGroupId) {
      return false;
    }
    return true;
  }

  private async handleSessionAttachRequest(
    frame: AttachFrame,
    expectedGeneration: number,
  ): Promise<void> {
    const sessionId = frame.sessionId!;
    const shouldGroup = Boolean(frame.urlMatch || frame.createUrl);
    const isStale = (): boolean => this.socketGeneration !== expectedGeneration;
    try {
      if (isStale()) return;
      const existing = this.sessions.get(sessionId);
      if (existing) {
        const stillMatches = await this.tabMatchesRequest(
          existing.tabId,
          frame.urlMatch,
          frame.tabId,
        );
        if (isStale()) return;
        if (stillMatches) {
          if (shouldGroup || existing.createdByHost) {
            await this.ensureTabInNodeToolGroup(existing.tabId);
            if (isStale()) return;
          }
          this.send<AttachedFrame>({
            kind: "attached",
            sessionId,
            tabId: existing.tabId,
          });
          return;
        }
        await this.teardownSession(
          sessionId,
          "Re-attaching to a new tab",
          false,
          false,
        );
        if (isStale()) return;
      }

      const excluded = this.activeTabIds(sessionId);
      for (const id of frame.excludeTabIds ?? []) excluded.add(id);

      // 1. Prefer the exact requested tab id when still open, matching, and unowned.
      if (frame.tabId !== undefined && !excluded.has(frame.tabId)) {
        const reusable = await this.tabMatchesRequest(
          frame.tabId,
          frame.urlMatch,
          frame.tabId,
        );
        if (isStale()) return;
        if (reusable) {
          try {
            await this.attachSessionTab(
              sessionId,
              frame.tabId,
              false,
              expectedGeneration,
              shouldGroup,
            );
            return;
          } catch {
            // Tab may have closed or become unattachable; fall through to search/create.
            excluded.add(frame.tabId);
          }
        }
      }

      // 2. Otherwise search for an existing unowned tab matching `urlMatch`.
      let tab = await findAttachableTab(frame.urlMatch, excluded);
      while (tab) {
        if (isStale()) return;
        try {
          await this.attachSessionTab(
            sessionId,
            tab.id,
            false,
            expectedGeneration,
            shouldGroup,
          );
          return;
        } catch (err) {
          if (!(err instanceof ForeignFrameError)) {
            throw err;
          }
          excluded.add(tab.id);
          tab = await findAttachableTab(frame.urlMatch, excluded);
        }
      }

      if (isStale()) return;

      // 3. When no unowned tab is open and `createUrl` was supplied, open a new background tab.
      if (frame.createUrl) {
        const createdId = await this.openBackgroundTab(
          frame.createUrl,
          frame.urlMatch,
          isStale,
        );
        if (createdId === null) {
          return;
        }
        try {
          await this.attachSessionTab(
            sessionId,
            createdId,
            true,
            expectedGeneration,
            true,
          );
          return;
        } catch (err) {
          await chrome.tabs.remove(createdId).catch(() => undefined);
          throw err;
        }
      }

      if (frame.urlMatch) {
        throw new Error(
          `No open tab matches ${frame.urlMatch}. Open it in Chrome, sign in, and try again.`,
        );
      }
      throw new Error(
        "No debuggable tab is open. Chrome blocks debugging of its own pages, other extensions' pages and the Web Store — open a normal web page and try again.",
      );
    } catch (err) {
      if (isStale()) return;
      this.send<ErrorFrame>({
        kind: "error",
        sessionId,
        message: errorMessage(err),
      });
    }
  }

  private async tabMatchesRequest(
    tabId: number,
    urlMatch?: string,
    expectedTabId?: number,
  ): Promise<boolean> {
    if (expectedTabId !== undefined && tabId !== expectedTabId) return false;
    try {
      const tab = await chrome.tabs.get(tabId);
      if (isTabInactive(tab)) return false;
      if (attachBlockReason(tab.url)) return false;
      if (urlMatch && !tab.url?.includes(urlMatch)) return false;
      return true;
    } catch {
      return false;
    }
  }

  private async attachSessionTab(
    sessionId: string,
    tabId: number,
    createdByHost: boolean,
    expectedGeneration: number,
    groupInNodeTool = false,
  ): Promise<void> {
    if (this.socketGeneration !== expectedGeneration) {
      if (createdByHost) {
        await chrome.tabs.remove(tabId).catch(() => undefined);
      }
      return;
    }
    try {
      await chrome.debugger.attach({ tabId }, CDP_PROTOCOL_VERSION);
    } catch (err) {
      if (errorMessage(err).includes("chrome-extension://")) {
        throw new ForeignFrameError();
      }
      throw err;
    }
    if (this.socketGeneration !== expectedGeneration) {
      await chrome.debugger.detach({ tabId }).catch(() => undefined);
      if (createdByHost) {
        await chrome.tabs.remove(tabId).catch(() => undefined);
      }
      return;
    }
    if (createdByHost) {
      this.hostCreatedTabIds.add(tabId);
    }
    const ownedByHost = createdByHost || this.hostCreatedTabIds.has(tabId);
    this.sessions.set(sessionId, {
      sessionId,
      tabId,
      createdByHost: ownedByHost,
    });
    if (groupInNodeTool || ownedByHost) {
      await this.ensureTabInNodeToolGroup(tabId);
      if (this.socketGeneration !== expectedGeneration) {
        return;
      }
    }
    this.lastError = null;
    this.send<AttachedFrame>({ kind: "attached", sessionId, tabId });
    this.emitStatus();
  }

  private async teardownSession(
    sessionId: string,
    reason: string,
    notifyHost: boolean,
    closeTab: boolean,
  ): Promise<void> {
    const session = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    if (session) {
      try {
        await chrome.debugger.detach({ tabId: session.tabId });
      } catch {
        // Tab may already be gone; detaching is best-effort.
      }
      if (
        closeTab &&
        (session.createdByHost || this.hostCreatedTabIds.has(session.tabId))
      ) {
        this.hostCreatedTabIds.delete(session.tabId);
        await chrome.tabs.remove(session.tabId).catch(() => undefined);
      }
    }
    if (notifyHost) {
      this.send<DetachFrame>({ kind: "detach", sessionId, reason });
    }
  }

  /**
   * Open a new background tab and wait until it commits an attachable URL.
   * Returns `null` (and removes the tab) if the socket dropped while waiting.
   */
  private async openBackgroundTab(
    createUrl: string,
    urlMatch: string | undefined,
    isStale: () => boolean,
  ): Promise<number | null> {
    const blocked = attachBlockReason(createUrl);
    if (blocked) {
      throw new Error(`Cannot open background tab ${createUrl}: ${blocked}`);
    }
    const created = await chrome.tabs.create({
      url: createUrl,
      active: false,
    });
    if (created.id === undefined) {
      throw new Error(
        "Chrome did not return a tab id for the newly created tab.",
      );
    }
    if (isStale()) {
      await chrome.tabs.remove(created.id).catch(() => undefined);
      return null;
    }
    await this.ensureTabInNodeToolGroup(created.id);
    if (isStale()) {
      await chrome.tabs.remove(created.id).catch(() => undefined);
      return null;
    }
    try {
      await waitForCreatedTabReady(created.id, urlMatch);
      if (isStale()) {
        await chrome.tabs.remove(created.id).catch(() => undefined);
        return null;
      }
      return created.id;
    } catch (err) {
      await chrome.tabs.remove(created.id).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Host-initiated single-tab attach: uses the active tab when debuggable,
   * otherwise the most recently used debuggable tab. Honors `excludeTabIds`,
   * `tabId`, and `createUrl` so failover never loops onto an excluded/dead tab.
   */
  private async handleAttachRequest(
    frame: AttachFrame,
    expectedGeneration?: number,
  ): Promise<void> {
    const shouldGroup = Boolean(frame.urlMatch || frame.createUrl);
    const isStale = (): boolean =>
      expectedGeneration !== undefined &&
      this.socketGeneration !== expectedGeneration;
    if (isStale()) return;

    const refused = new Set<number>(frame.excludeTabIds ?? []);
    if (
      this.attachedTabId !== null &&
      !refused.has(this.attachedTabId) &&
      (frame.tabId === undefined || this.attachedTabId === frame.tabId) &&
      (await this.attachedTabMatches(frame.urlMatch))
    ) {
      if (isStale()) return;
      if (shouldGroup || this.hostCreatedTabIds.has(this.attachedTabId)) {
        await this.ensureTabInNodeToolGroup(this.attachedTabId);
        if (isStale()) return;
      }
      this.send<AttachedFrame>({
        kind: "attached",
        tabId: this.attachedTabId,
      });
      return;
    }
    try {
      if (frame.tabId !== undefined && !refused.has(frame.tabId)) {
        const reusable = await this.tabMatchesRequest(
          frame.tabId,
          frame.urlMatch,
          frame.tabId,
        );
        if (isStale()) return;
        if (reusable) {
          try {
            await this.attachTab(frame.tabId, expectedGeneration, shouldGroup);
            return;
          } catch {
            refused.add(frame.tabId);
          }
        }
      }

      let tab = await findAttachableTab(frame.urlMatch, refused);
      if (isStale()) return;
      let lastForeignFrameError: ForeignFrameError | null = null;
      while (tab) {
        if (isStale()) return;
        try {
          await this.attachTab(tab.id, expectedGeneration, shouldGroup);
          return;
        } catch (err) {
          if (!(err instanceof ForeignFrameError)) {
            throw err;
          }
          lastForeignFrameError = err;
          refused.add(tab.id);
          tab = await findAttachableTab(frame.urlMatch, refused);
        }
      }

      if (isStale()) return;

      if (frame.createUrl) {
        const createdId = await this.openBackgroundTab(
          frame.createUrl,
          frame.urlMatch,
          isStale,
        );
        if (createdId === null) {
          return;
        }
        try {
          await this.attachTab(createdId, expectedGeneration, true);
          if (this.attachedTabId === createdId) {
            this.hostCreatedTabIds.add(createdId);
          } else {
            await chrome.tabs.remove(createdId).catch(() => undefined);
          }
          return;
        } catch (err) {
          await chrome.tabs.remove(createdId).catch(() => undefined);
          throw err;
        }
      }

      if (lastForeignFrameError) {
        throw lastForeignFrameError;
      }
      if (frame.urlMatch) {
        throw new Error(
          `No open tab matches ${frame.urlMatch}. Open it in Chrome, sign in, and try again.`,
        );
      }
      throw new Error(
        "No debuggable tab is open. Chrome blocks debugging of its own pages, other extensions' pages and the Web Store — open a normal web page and try again.",
      );
    } catch (err) {
      if (isStale()) return;
      this.sendFatal(errorMessage(err));
    }
  }

  /** Whether the attached tab is still live and satisfies the host's URL hint. */
  private async attachedTabMatches(urlMatch?: string): Promise<boolean> {
    if (this.attachedTabId === null) {
      return true;
    }
    try {
      const tab = await chrome.tabs.get(this.attachedTabId);
      if (isTabInactive(tab)) {
        return false;
      }
      if (!urlMatch) {
        return true;
      }
      return tab.url?.includes(urlMatch) ?? false;
    } catch {
      return false;
    }
  }

  private async attachTab(
    tabId: number,
    expectedGeneration?: number,
    groupInNodeTool = false,
  ): Promise<void> {
    const isStale = (): boolean =>
      expectedGeneration !== undefined &&
      this.socketGeneration !== expectedGeneration;
    if (isStale()) return;
    if (this.attachedTabId === tabId) {
      if (groupInNodeTool) {
        await this.ensureTabInNodeToolGroup(tabId);
        if (isStale()) return;
      }
      this.send<AttachedFrame>({ kind: "attached", tabId });
      this.emitStatus();
      return;
    }
    if (this.attachedTabId !== null) {
      await this.teardownDebugger("Re-attaching to a new tab", false);
      if (isStale()) return;
    }
    try {
      await chrome.debugger.attach({ tabId }, CDP_PROTOCOL_VERSION);
    } catch (err) {
      if (errorMessage(err).includes("chrome-extension://")) {
        throw new ForeignFrameError();
      }
      throw err;
    }
    if (isStale()) {
      await chrome.debugger.detach({ tabId }).catch(() => undefined);
      this.hostOwnsTab = false;
      return;
    }
    this.attachedTabId = tabId;
    if (groupInNodeTool) {
      await this.ensureTabInNodeToolGroup(tabId);
      if (isStale()) return;
    }
    this.lastError = null;
    this.send<AttachedFrame>({ kind: "attached", tabId });
    this.emitStatus();
  }

  /**
   * Detach the debugger and optionally notify the host with a `detach` frame.
   * `notifyHost` is false when the host itself requested the detach.
   */
  private async teardownDebugger(
    reason: string,
    notifyHost: boolean,
  ): Promise<void> {
    const tabId = this.attachedTabId;
    this.attachedTabId = null;
    if (tabId === null) {
      return;
    }
    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      // Tab may already be gone; detaching is best-effort.
    }
    if (notifyHost) {
      this.send<DetachFrame>({ kind: "detach", reason });
    }
  }

  private send<T extends ExtensionExtToHostFrame | PingFrame>(frame: T): void {
    if (!this.socket || this.socket.readyState !== WS_READY_STATE_OPEN) {
      return;
    }
    try {
      this.socket.send(JSON.stringify(frame));
    } catch {
      // Socket closed concurrently; the close handler triggers cleanup/reconnect.
    }
  }

  private sendFatal(message: string): void {
    this.lastError = message;
    this.send<ErrorFrame>({ kind: "error", message });
  }

  private setConnection(state: RelayConnectionState): void {
    this.connection = state;
    this.emitStatus();
  }

  private emitStatus(): void {
    const status = this.getStatus();
    for (const listener of this.statusListeners) {
      listener(status);
    }
  }

  private ensureKeepalive(): void {
    chrome.alarms.create(KEEPALIVE_ALARM, {
      periodInMinutes: KEEPALIVE_PERIOD_MINUTES,
    });
  }
}

/**
 * Why Chrome refuses to let this extension debug `url`, or null when it does.
 */
export function attachBlockReason(url: string | undefined): string | null {
  if (!url) {
    return "Chrome reported no URL for it, which means the page is still loading or is a restricted page.";
  }
  const ownPrefix = `chrome-extension://${chrome.runtime?.id ?? ""}/`;
  if (url.startsWith("chrome-extension://") && !url.startsWith(ownPrefix)) {
    return "it belongs to another Chrome extension, and Chrome blocks debugging those.";
  }
  const scheme = url.slice(0, url.indexOf(":") + 1).toLowerCase();
  if (BLOCKED_SCHEMES.has(scheme)) {
    return `Chrome blocks debugging of ${scheme}// pages.`;
  }
  if (WEB_STORE_HOSTS.some((host) => url.includes(host))) {
    return "Chrome blocks debugging of the Chrome Web Store.";
  }
  return null;
}

/**
 * Chrome refuses to debug a tab when any frame in it belongs to another
 * extension, even when the tab itself is an ordinary web page.
 */
export class ForeignFrameError extends Error {
  constructor() {
    super(
      'Chrome refused to debug this tab because another extension embeds a frame in it (password managers and screen recorders do this). Set that extension\'s site access to "On click" for this site, or use a different tab.',
    );
    this.name = "ForeignFrameError";
  }
}

/** Schemes `chrome.debugger` always refuses. */
const BLOCKED_SCHEMES = new Set([
  "chrome:",
  "chrome-untrusted:",
  "devtools:",
  "edge:",
  "about:",
]);

/** The Web Store is special-cased by Chrome, both old and new host. */
const WEB_STORE_HOSTS = [
  "chrome.google.com/webstore",
  "chromewebstore.google.com",
];

/** Chrome 132+ adds `frozen` on `chrome.tabs.Tab` alongside `discarded`. */
type ChromeTabWithLifecycle = chrome.tabs.Tab & { frozen?: boolean };

/** True when Chrome Memory Saver has discarded or frozen the tab's renderer. */
function isTabInactive(tab: ChromeTabWithLifecycle): boolean {
  return tab.discarded === true || tab.frozen === true;
}

/**
 * The tab a host-initiated attach should use: the active live tab when it is
 * debuggable, else the most recently accessed live tab that is. Discarded and
 * frozen tabs are skipped so Chrome Memory Saver never stalls CDP commands.
 */
export async function findAttachableTab(
  urlMatch?: string,
  exclude: ReadonlySet<number> = new Set(),
): Promise<{ id: number } | null> {
  const usable = (tab: ChromeTabWithLifecycle): boolean =>
    tab.id !== undefined &&
    !exclude.has(tab.id) &&
    !isTabInactive(tab) &&
    !attachBlockReason(tab.url);
  if (urlMatch) {
    const all = await chrome.tabs.query({});
    const matches = all.filter(
      (tab) => usable(tab) && tab.url?.includes(urlMatch),
    );
    matches.sort((a, b) => {
      const activeDelta = Number(Boolean(b.active)) - Number(Boolean(a.active));
      if (activeDelta !== 0) return activeDelta;
      return (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0);
    });
    const best = matches[0];
    return best?.id !== undefined ? { id: best.id } : null;
  }
  const [active] = await chrome.tabs.query({
    active: true,
    currentWindow: true,
  });
  if (active && usable(active)) {
    return { id: active.id as number };
  }
  const all = await chrome.tabs.query({});
  const candidates = all.filter(usable);
  if (candidates.length === 0) {
    return null;
  }
  const best = candidates.reduce((a, b) =>
    (b.lastAccessed ?? (b.active ? 1 : 0)) >
    (a.lastAccessed ?? (a.active ? 1 : 0))
      ? b
      : a,
  );
  return { id: best.id as number };
}

/**
 * Wait until a newly opened background tab has committed a non-blocked URL
 * before attaching `chrome.debugger`.
 */
async function waitForCreatedTabReady(
  tabId: number,
  urlMatch?: string,
  timeoutMs = CREATED_TAB_READY_TIMEOUT_MS,
): Promise<void> {
  const isReady = (tab: chrome.tabs.Tab): boolean => {
    const url = tab.url;
    if (!url || attachBlockReason(url)) return false;
    if (urlMatch && !url.includes(urlMatch)) return tab.status === "complete";
    return true;
  };
  try {
    const initial = await chrome.tabs.get(tabId);
    if (isReady(initial)) return;
  } catch {
    throw new Error("The newly opened tab closed before loading.");
  }
  if (!chrome.tabs.onUpdated) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      clearTimeout(timer);
      chrome.tabs.onUpdated?.removeListener(onUpdated);
      chrome.tabs.onRemoved?.removeListener(onRemoved);
    };
    const onUpdated = (
      updatedId: number,
      _info: chrome.tabs.TabChangeInfo,
      tab: chrome.tabs.Tab,
    ): void => {
      if (updatedId !== tabId) return;
      if (isReady(tab)) {
        cleanup();
        resolve();
      }
    };
    const onRemoved = (removedId: number): void => {
      if (removedId !== tabId) return;
      cleanup();
      reject(new Error("The newly opened tab closed before loading."));
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved?.addListener(onRemoved);
  });
}

/** The keepalive alarm name, exported for the service worker's alarm router. */
export const KEEPALIVE_ALARM_NAME = KEEPALIVE_ALARM;

function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === "string") {
    return err;
  }
  if (
    typeof err === "object" &&
    err !== null &&
    typeof (err as { message?: unknown }).message === "string"
  ) {
    return (err as { message: string }).message;
  }
  return "Unknown error.";
}

export type { ExtensionFrame };
