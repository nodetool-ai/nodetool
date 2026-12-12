/**
 * CDP relay: the heart of the thin proxy.
 *
 * Maintains a native messaging port to the Nodetool native host (see
 * `packages/browser/src/extension/native-host.ts`). The host exposes a local
 * unix socket, so the backend and the CLI reach this relay with no server in
 * between. When the user explicitly attaches a tab, the relay bridges JSON wire
 * frames to the `chrome.debugger` API:
 *
 *   host {kind:"cdp"}        -> chrome.debugger.sendCommand -> {kind:"cdp_result"}
 *   chrome.debugger.onEvent  -> {kind:"cdp_event"}                       host
 *   host {kind:"attach"}     -> chrome.debugger.attach     -> {kind:"attached"}
 *   host {kind:"detach"}     -> chrome.debugger.detach      (+ {kind:"detach"})
 *   host {kind:"ping"}       -> {kind:"pong"}
 *   chrome.debugger.onDetach -> {kind:"error"} (fatal) + teardown
 *
 * The relay never originates CDP commands; it is a pure conduit. Attach is
 * driven by a user gesture in the popup (`attachActiveTab`), never
 * automatically.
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
  type PongFrame,
} from "./protocol.js";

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

/** Connection lifecycle for the popup to render. */
export type RelayConnectionState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "error";

/** A snapshot of relay state for the popup. */
export interface RelayStatus {
  connection: RelayConnectionState;
  /** The tab id the debugger is attached to, or null when detached. */
  attachedTabId: number | null;
  /** Last error message, if any. */
  lastError: string | null;
}

/** Native messaging host name. Must match `NATIVE_HOST_NAME` in `@nodetool-ai/browser`. */
export const NATIVE_HOST_NAME = "ai.nodetool.browser_bridge";

/** Reconnect backoff bounds (ms). */
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

/** Keepalive alarm name and period. Service workers idle out after ~30s. */
const KEEPALIVE_ALARM = "nodetool-cdp-keepalive";
const KEEPALIVE_PERIOD_MINUTES = 0.4; // ~24s, under the 30s idle threshold.

type StatusListener = (status: RelayStatus) => void;

/**
 * Singleton relay. The service worker constructs exactly one of these.
 */
export class CdpRelay {
  private port: chrome.runtime.Port | null = null;
  private portGeneration = 0;
  private connection: RelayConnectionState = "disconnected";
  private attachedTabId: number | null = null;
  private hostOwnsTab = false;
  private readonly sessions = new Map<string, RelaySession>();
  private readonly hostCreatedTabIds = new Set<number>();
  private controlQueue: Promise<void> = Promise.resolve();
  private lastError: string | null = null;
  private reconnectDelay = RECONNECT_MIN_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private readonly statusListeners = new Set<StatusListener>();

  /**
   * The `chrome.debugger` onEvent/onDetach handlers are bound once and kept so
   * they can be removed on teardown.
   */
  private readonly onDebuggerEvent = (
    source: chrome.debugger.Debuggee,
    method: string,
    params?: object,
  ): void => {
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
   * Open the native messaging port. Idempotent: safe to call from the service
   * worker's top-level boot, `onInstalled`, and `onStartup`. The one-time
   * listener/alarm setup runs once; subsequent calls only ensure the port is
   * (re)connecting.
   */
  async start(): Promise<void> {
    if (!this.started) {
      this.started = true;
      chrome.debugger.onEvent.addListener(this.onDebuggerEvent);
      chrome.debugger.onDetach.addListener(this.onDebuggerDetach);
      chrome.tabs.onRemoved?.addListener((tabId) => {
        this.hostCreatedTabIds.delete(tabId);
      });
      this.ensureKeepalive();
    }
    this.connect();
  }

  /** Current status snapshot. */
  getStatus(): RelayStatus {
    const firstSessionTab = this.sessions.values().next().value?.tabId ?? null;
    return {
      connection: this.connection,
      attachedTabId: this.attachedTabId ?? firstSessionTab,
      lastError: this.lastError,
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
   *
   * The user picked this tab, so an undebuggable one is an error with the
   * reason spelled out — not a silent jump to some other tab.
   */
  async attachActiveTab(): Promise<number> {
    if (this.hostOwnsTab || this.sessions.size > 0) throw new Error("A browser client owns the tab. Stop its request before attaching another tab.");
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
    if (this.hostOwnsTab || this.sessions.size > 0) throw new Error("A browser client owns the tab. Stop its request before attaching another tab.");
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

  /** Reply to a keepalive alarm by reconnecting a dropped port. */
  handleKeepalive(): void {
    if (this.connection === "disconnected" || this.connection === "error") {
      this.connect();
    }
  }

  private connect(): void {
    if (this.port) {
      return;
    }
    this.setConnection("connecting");

    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    } catch (err) {
      this.lastError = errorMessage(err);
      this.setConnection("error");
      this.scheduleReconnect();
      return;
    }
    this.port = port;
    const expectedGeneration = ++this.portGeneration;

    port.onMessage.addListener((message: unknown) => {
      if (this.port !== port || this.portGeneration !== expectedGeneration) {
        return;
      }
      const frame = asFrame(message);
      if (frame?.kind === "attach" || frame?.kind === "detach") {
        this.controlQueue = this.controlQueue
          .then(() => {
            if (this.port !== port || this.portGeneration !== expectedGeneration) return;
            return this.handleMessage(message, expectedGeneration);
          })
          .catch((error) => {
            if (this.port !== port || this.portGeneration !== expectedGeneration) return;
            if (frame.sessionId) {
              this.send<ErrorFrame>({ kind: "error", sessionId: frame.sessionId, message: errorMessage(error) });
            } else {
              this.sendFatal(errorMessage(error));
            }
          });
      } else {
        void this.handleMessage(message, expectedGeneration);
      }
    });

    port.onDisconnect.addListener(() => {
      // Chrome reports a missing or forbidden host here, as `lastError`.
      const reason = chrome.runtime.lastError?.message ?? null;
      if (this.port === port) {
        this.port = null;
        this.portGeneration += 1;
      }
      for (const session of [...this.sessions.values()]) {
        void this.teardownSession(session.sessionId, "Native host disconnected", false, false);
      }
      this.lastError = reason;
      this.setConnection(reason ? "error" : "disconnected");
      this.scheduleReconnect();
    });

    this.reconnectDelay = RECONNECT_MIN_MS;
    this.lastError = null;
    this.setConnection("connected");
  }

  private scheduleReconnect(): void {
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

  private async handleMessage(raw: unknown, expectedGeneration: number): Promise<void> {
    if (this.portGeneration !== expectedGeneration) {
      return;
    }
    const frame = asFrame(raw);
    if (!frame) {
      return;
    }
    switch (frame.kind) {
      case "cdp":
        await this.handleCdpCommand(frame.id, frame.method, frame.params, frame.sessionId, expectedGeneration);
        break;
      case "attach":
        if (frame.sessionId) {
          await this.handleSessionAttachRequest(frame, expectedGeneration);
        } else {
          this.hostOwnsTab = true;
          await this.handleAttachRequest(frame.urlMatch, expectedGeneration);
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
          this.send<DetachFrame>({ kind: "detach", reason: frame.reason ?? "Host detached" });
          this.emitStatus();
        }
        break;
      case "ping":
        this.send<PongFrame>({ kind: "pong", ts: frame.ts });
        break;
      default:
        // asset_chunk and other host→ext frames are handled by future
        // upload/capture features; the relay ignores unknown kinds.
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
    const tabId = sessionId ? (this.sessions.get(sessionId)?.tabId ?? null) : this.attachedTabId;
    if (tabId === null) {
      if (expectedGeneration !== undefined && this.portGeneration !== expectedGeneration) return;
      this.send<CdpResultFrame>({
        kind: "cdp_result",
        id,
        ...(sessionId ? { sessionId } : {}),
        error: { message: "Debugger is not attached to any tab." },
      });
      return;
    }
    try {
      const result = await chrome.debugger.sendCommand(
        { tabId },
        method,
        params ?? {},
      );
      if (expectedGeneration !== undefined && this.portGeneration !== expectedGeneration) return;
      this.send<CdpResultFrame>({
        kind: "cdp_result",
        id,
        ...(sessionId ? { sessionId } : {}),
        result: (result ?? {}) as Record<string, unknown>,
      });
    } catch (err) {
      if (expectedGeneration !== undefined && this.portGeneration !== expectedGeneration) return;
      this.send<CdpResultFrame>({
        kind: "cdp_result",
        id,
        ...(sessionId ? { sessionId } : {}),
        error: { message: errorMessage(err) },
      });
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

  private async handleSessionAttachRequest(
    frame: AttachFrame,
    expectedGeneration: number,
  ): Promise<void> {
    const sessionId = frame.sessionId!;
    const isStale = (): boolean => this.portGeneration !== expectedGeneration;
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
          this.send<AttachedFrame>({ kind: "attached", sessionId, tabId: existing.tabId });
          return;
        }
        await this.teardownSession(sessionId, "Re-attaching to a new tab", false, false);
        if (isStale()) return;
      }

      const excluded = this.activeTabIds(sessionId);
      for (const id of frame.excludeTabIds ?? []) excluded.add(id);

      // 1. Prefer the exact requested tab id when still open, matching, and unowned.
      if (frame.tabId !== undefined && !excluded.has(frame.tabId)) {
        const reusable = await this.tabMatchesRequest(frame.tabId, frame.urlMatch, frame.tabId);
        if (isStale()) return;
        if (reusable) {
          try {
            await this.attachSessionTab(sessionId, frame.tabId, false, expectedGeneration);
            return;
          } catch (err) {
            if (!(err instanceof ForeignFrameError)) {
              // Tab may have closed or become unattachable; fall through to search/create.
              excluded.add(frame.tabId);
            } else {
              excluded.add(frame.tabId);
            }
          }
        }
      }

      // 2. Otherwise search for an existing unowned tab matching `urlMatch`.
      let tab = await findAttachableTab(frame.urlMatch, excluded);
      while (tab) {
        if (isStale()) return;
        try {
          await this.attachSessionTab(sessionId, tab.id, false, expectedGeneration);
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
        const blocked = attachBlockReason(frame.createUrl);
        if (blocked) {
          throw new Error(`Cannot open background tab ${frame.createUrl}: ${blocked}`);
        }
        const created = await chrome.tabs.create({ url: frame.createUrl, active: false });
        if (created.id === undefined) {
          throw new Error("Chrome did not return a tab id for the newly created tab.");
        }
        if (isStale()) {
          await chrome.tabs.remove(created.id).catch(() => undefined);
          return;
        }
        try {
          await waitForCreatedTabReady(created.id, frame.urlMatch);
          if (isStale()) {
            await chrome.tabs.remove(created.id).catch(() => undefined);
            return;
          }
          await this.attachSessionTab(sessionId, created.id, true, expectedGeneration);
          return;
        } catch (err) {
          await chrome.tabs.remove(created.id).catch(() => undefined);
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
  ): Promise<void> {
    if (this.portGeneration !== expectedGeneration) {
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
    if (this.portGeneration !== expectedGeneration) {
      await chrome.debugger.detach({ tabId }).catch(() => undefined);
      if (createdByHost) {
        await chrome.tabs.remove(tabId).catch(() => undefined);
      }
      return;
    }
    if (createdByHost) {
      this.hostCreatedTabIds.add(tabId);
    }
    this.sessions.set(sessionId, {
      sessionId,
      tabId,
      createdByHost: createdByHost || this.hostCreatedTabIds.has(tabId),
    });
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
      if (closeTab && (session.createdByHost || this.hostCreatedTabIds.has(session.tabId))) {
        this.hostCreatedTabIds.delete(session.tabId);
        await chrome.tabs.remove(session.tabId).catch(() => undefined);
      }
    }
    if (notifyHost) {
      this.send<DetachFrame>({ kind: "detach", sessionId, reason });
    }
  }

  /**
   * Host-initiated attach. The host cannot pick the tab, so the relay picks
   * one: the active tab when Chrome allows debugging it, otherwise the most
   * recently used tab that it does allow.
   *
   * The active tab is often not attachable — another extension's page, the
   * Web Store, a `chrome://` page — and `chrome.debugger.attach` then fails
   * with a bare Chrome string ("Cannot access a chrome-extension:// URL of
   * different extension") that reaches the agent as an unexplained tool
   * error. Falling back to a real web page is what the host asked for anyway.
   */
  private async handleAttachRequest(urlMatch?: string, expectedGeneration?: number): Promise<void> {
    const isStale = (): boolean =>
      expectedGeneration !== undefined && this.portGeneration !== expectedGeneration;
    if (isStale()) return;
    if (this.attachedTabId !== null && (await this.attachedTabMatches(urlMatch))) {
      if (isStale()) return;
      this.send<AttachedFrame>({
        kind: "attached",
        tabId: this.attachedTabId,
      });
      return;
    }
    try {
      // A web page can still refuse the debugger when another extension
      // embeds a frame in it, so a refused tab moves the search to the next.
      const refused = new Set<number>();
      let tab = await findAttachableTab(urlMatch, refused);
      if (isStale()) return;
      if (!tab) {
        if (urlMatch) {
          throw new Error(
            `No open tab matches ${urlMatch}. Open it in Chrome, sign in, and try again.`,
          );
        }
        throw new Error(
          "No debuggable tab is open. Chrome blocks debugging of its own pages, other extensions' pages and the Web Store — open a normal web page and try again.",
        );
      }
      for (;;) {
        if (isStale()) return;
        try {
          await this.attachTab(tab.id, expectedGeneration);
          return;
        } catch (err) {
          if (!(err instanceof ForeignFrameError)) {
            throw err;
          }
          refused.add(tab.id);
          const next = await findAttachableTab(urlMatch, refused);
          if (!next) {
            throw err;
          }
          tab = next;
        }
      }
    } catch (err) {
      if (isStale()) return;
      this.sendFatal(errorMessage(err));
    }
  }

  /** Whether the attached tab satisfies the host's URL hint, if it gave one. */
  private async attachedTabMatches(urlMatch?: string): Promise<boolean> {
    if (!urlMatch || this.attachedTabId === null) {
      return true;
    }
    try {
      const tab = await chrome.tabs.get(this.attachedTabId);
      return tab.url?.includes(urlMatch) ?? false;
    } catch {
      return false;
    }
  }

  private async attachTab(tabId: number, expectedGeneration?: number): Promise<void> {
    const isStale = (): boolean =>
      expectedGeneration !== undefined && this.portGeneration !== expectedGeneration;
    if (isStale()) return;
    if (this.attachedTabId === tabId) {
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

  private send<T extends ExtensionExtToHostFrame>(frame: T): void {
    this.port?.postMessage(frame);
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
 *
 * `chrome.debugger.attach` enforces these itself, but only after the fact and
 * with a message that says nothing about what to do. Checking first turns the
 * failure into an instruction and lets the host-initiated path pick another
 * tab. Own-extension pages stay allowed: Chrome only blocks *other*
 * extensions.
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
 * extension, even when the tab itself is an ordinary web page. Password
 * managers, screen recorders and AI sidebars embed such frames. The tab URL
 * does not show this, so only the attach itself detects it.
 */
export class ForeignFrameError extends Error {
  constructor() {
    super(
      "Chrome refused to debug this tab because another extension embeds a frame in it (password managers and screen recorders do this). Set that extension's site access to \"On click\" for this site, or use a different tab.",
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

/**
 * The tab a host-initiated attach should use: the active one when it is
 * debuggable, else the most recently used tab that is.
 */
export async function findAttachableTab(
  urlMatch?: string,
  exclude: ReadonlySet<number> = new Set(),
): Promise<{ id: number } | null> {
  const usable = (tab: chrome.tabs.Tab): boolean =>
    tab.id !== undefined && !exclude.has(tab.id) && !attachBlockReason(tab.url);
  if (urlMatch) {
    const all = await chrome.tabs.query({});
    const matches = all.filter(
      (tab) => usable(tab) && tab.url?.includes(urlMatch),
    );
    const best = matches.find((tab) => tab.active) ?? matches[0];
    return best?.id !== undefined ? { id: best.id } : null;
  }
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active && usable(active)) {
    return { id: active.id as number };
  }
  const all = await chrome.tabs.query({});
  const candidates = all.filter(usable);
  if (candidates.length === 0) {
    return null;
  }
  // `lastAccessed` is only on newer Chrome; without it the active tab of the
  // most recent window is the best guess, and tabs.query returns tabs in
  // window order with the active one flagged.
  const best = candidates.reduce((a, b) =>
    (b.lastAccessed ?? (b.active ? 1 : 0)) > (a.lastAccessed ?? (a.active ? 1 : 0))
      ? b
      : a,
  );
  return { id: best.id as number };
}

/**
 * Wait until a newly opened background tab has committed a non-blocked URL
 * (and, if `urlMatch` is given, matches it or finishes loading) before
 * attaching `chrome.debugger` so `location.hostname` sees the target host.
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
    const onUpdated = (updatedId: number, _info: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab): void => {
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

/** A native message is a parsed JSON object; accept it when it has a string `kind`. */
function asFrame(value: unknown): ExtensionFrame | null {
  if (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { kind?: unknown }).kind === "string"
  ) {
    return value as ExtensionFrame;
  }
  return null;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === "string") {
    return err;
  }
  // chrome.runtime.lastError-style objects expose a `message` string.
  if (
    typeof err === "object" &&
    err !== null &&
    typeof (err as { message?: unknown }).message === "string"
  ) {
    return (err as { message: string }).message;
  }
  return "Unknown error.";
}

// Re-export the frame union for consumers that want the type without reaching
// into protocol directly.
export type { ExtensionFrame };
