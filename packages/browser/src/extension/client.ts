/**
 * RPC layer that speaks the extension wire protocol and exposes a synthetic
 * `chrome-remote-interface`-shaped `client`.
 *
 * The agentic action loop (`CdpPage`) is transport-agnostic: it only ever uses
 * `client.Domain.command(params) => Promise<result>` and
 * `client.Domain.event(cb) => unsubscribe`. This module replicates exactly that
 * shape, but instead of talking to a local CDP socket it tunnels CDP commands
 * and events to/from the Chrome extension over a JSON side channel.
 *
 * Transport is pluggable. By default the client connects to the native
 * messaging host's unix socket (see {@link createSocketChannel}), which needs no
 * server. Tests pass their own {@link ExtensionChannel}.
 *
 * See {@link file://./protocol.ts} for the wire-protocol types.
 */

import type {
  AttachFrame,
  CdpCommandFrame,
  CdpEventFrame,
  CdpResultFrame,
  DetachFrame,
  ExtensionFrame,
  ExtensionHostToExtFrame
} from "./protocol.js";
import { createLogger } from "@nodetool-ai/config";
import { createSocketChannel } from "./socket-channel.js";

const log = createLogger("nodetool.browser.extension");

/** Heartbeat interval. A missed pong by the next tick fails the connection. */
const HEARTBEAT_MS = 15_000;

/** A command without a reply by then fails, so a stuck tab cannot hang a caller. */
const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;

/** A responsive tab evaluates `1` well inside this. */
const HEALTH_CHECK_TIMEOUT_MS = 5_000;

/** A bidirectional frame channel to the extension. */
export interface ExtensionChannel {
  /** Send a host→ext frame. */
  send(frame: ExtensionHostToExtFrame): void;
  /** Register a handler for inbound ext→host frames. Idempotent per instance. */
  onMessage(handler: (frame: ExtensionFrame) => void): void;
  /** Tear down the channel. */
  close(): void;
  /**
   * Called with whether a request is in flight. A channel may hold its
   * connection open only while busy, so an idle connection does not keep the
   * process alive.
   */
  setBusy?(busy: boolean): void;
}

/** Listener for forwarded CDP events, keyed by fully-qualified method name. */
type EventListener = (params: Record<string, unknown>) => void;

/**
 * A synthetic CDP domain member. One callable services both shapes `CdpPage`
 * uses: a command `(params?) => Promise<result>` and an event subscription
 * `(cb) => unsubscribe`. Overloads keep call sites typed; the runtime branches
 * on whether the argument is a function.
 */
interface DomainMember {
  (params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  (cb: (params: Record<string, unknown>) => void): () => void;
}

/** A synthetic CDP domain namespace (commands + events as own properties). */
type DomainNamespace = Record<string, DomainMember>;

/**
 * The synthetic `chrome-remote-interface` client surface consumed by
 * `CdpPage`. Each domain is a plain object whose own keys are command/event
 * functions; `CdpPage` only does property access + call, including dynamic
 * access like `client.Page[eventName](cb)`.
 */
export interface ExtensionCdpClientApi {
  Page: DomainNamespace;
  Runtime: DomainNamespace;
  Network: DomainNamespace;
  DOM: DomainNamespace;
  Input: DomainNamespace;
  Emulation: DomainNamespace;
  Console: DomainNamespace;
  Fetch: DomainNamespace;
  IO: DomainNamespace;
  /** Close the underlying transport. Mirrors `chrome-remote-interface`'s `close`. */
  close(): Promise<void>;
}

interface PendingCommand {
  resolve: (result: Record<string, unknown>) => void;
  reject: (err: Error) => void;
}

export interface ExtensionCdpClientOptions {
  /** Logical session key routed in attach/detach control frames. */
  sessionId?: string;
  /** How long a CDP command may wait for its reply. */
  commandTimeoutMs?: number;
}

export interface ExtensionAttachTarget {
  /** Prefer a tab whose URL contains this text. */
  urlMatch?: string;
  /** Attach directly to this Chrome tab id when still open and debuggable. */
  tabId?: number;
  /** Skip these Chrome tab ids when searching for a tab matching `urlMatch`. */
  excludeTabIds?: number[];
  /** Open a new background tab at this URL when no unexcluded tab matches `urlMatch`. */
  createUrl?: string;
}

/**
 * RPC bridge to the Chrome extension. Construct, then read {@link client}.
 *
 * Lifecycle: construct → {@link attach} → use {@link client} → {@link detach}
 * (or {@link close}). The default socket channel connects on construction and
 * buffers frames until it is up.
 */
export class ExtensionCdpClient {
  private readonly channel: ExtensionChannel;
  private readonly sessionId?: string;
  private readonly commandTimeoutMs: number;
  private tabId: number | null = null;
  private multiSessionSupported = false;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCommand>();
  /** method → set of listeners. CDP event names are fully qualified. */
  private readonly eventListeners = new Map<string, Set<EventListener>>();
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private awaitingPong = false;
  private closed = false;
  /** Resolves on the next `attached` control frame. */
  private attachResolve: (() => void) | null = null;
  private attachReject: ((err: Error) => void) | null = null;

  /** The synthetic `chrome-remote-interface`-shaped client. */
  readonly client: ExtensionCdpClientApi;

  /**
   * @param transport A frame channel. When omitted, the client connects to the
   *   native messaging host's socket.
   */
  constructor(
    transport?: ExtensionChannel,
    options: ExtensionCdpClientOptions = {}
  ) {
    this.sessionId = options.sessionId;
    this.commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.channel = transport ?? createSocketChannel();
    this.channel.onMessage((frame) => this.handleFrame(frame));
    this.client = this.buildClient();
    this.startHeartbeat();
  }

  /** The Chrome tab id attached by this client, or null before attach completes. */
  getTabId(): number | null {
    return this.tabId;
  }

  /** Whether the connected extension acknowledged this client's `sessionId` for concurrent tabs. */
  isMultiSessionSupported(): boolean {
    return this.multiSessionSupported;
  }

  /**
   * Send an `attach` control frame and resolve once the extension acknowledges
   * with `attached`. Rejects on a fatal `error`/`detach` before acknowledgment.
   */
  attach(timeoutMs = 30_000, target?: string | ExtensionAttachTarget): Promise<void> {
    const opts: ExtensionAttachTarget =
      typeof target === "string" ? { urlMatch: target } : (target ?? {});
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.attachResolve = null;
        this.attachReject = null;
        this.updateBusy();
        log.warn(
          `Attach timed out after ${timeoutMs}ms — no 'attached' frame from ` +
            "the extension (is it installed and attached to a tab?)"
        );
        reject(new Error(`Timed out after ${timeoutMs}ms attaching to extension`));
      }, timeoutMs);
      this.attachResolve = () => {
        clearTimeout(timer);
        resolve();
      };
      this.attachReject = (err) => {
        clearTimeout(timer);
        reject(err);
      };
      this.updateBusy();
      log.debug("Sending attach frame", { sessionId: this.sessionId, urlMatch: opts.urlMatch, tabId: opts.tabId });
      const frame: AttachFrame = { kind: "attach", sessionId: this.sessionId };
      if (opts.urlMatch !== undefined) frame.urlMatch = opts.urlMatch;
      if (opts.tabId !== undefined) frame.tabId = opts.tabId;
      if (opts.excludeTabIds && opts.excludeTabIds.length > 0) frame.excludeTabIds = opts.excludeTabIds;
      if (opts.createUrl !== undefined) frame.createUrl = opts.createUrl;
      this.channel.send(frame);
    });
  }

  /**
   * Evaluate `1` in the attached tab. Chrome acknowledges an attach even when
   * the tab's renderer is frozen or discarded, and then no command ever
   * returns. This turns that state into one clear error.
   */
  async checkHealth(timeoutMs = HEALTH_CHECK_TIMEOUT_MS): Promise<void> {
    try {
      await this.sendCommand("Runtime.evaluate", { expression: "1", returnByValue: true }, timeoutMs);
    } catch (err) {
      const tab = this.tabId === null ? "The attached tab" : `The attached tab (id ${this.tabId})`;
      throw new Error(`${tab} does not respond to the debugger. Reload the tab and try again`, { cause: err });
    }
  }

  /** Send a `detach` control frame. Does not close the transport. */
  detach(reason?: string, options?: { closeTab?: boolean }): void {
    if (this.closed) return;
    const frame: DetachFrame = { kind: "detach", sessionId: this.sessionId, reason };
    if (options?.closeTab) frame.closeTab = true;
    this.channel.send(frame);
  }

  /**
   * Reject all pending commands, stop the heartbeat, and close the transport.
   * Safe to call multiple times.
   */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.stopHeartbeat();
    const error = new Error("Extension CDP connection closed");
    this.attachReject?.(error);
    this.attachReject = null;
    this.attachResolve = null;
    this.rejectAll(error);
    try {
      this.channel.close();
    } catch {
      // ignore
    }
  }

  // --- internal -----------------------------------------------------------

  private buildClient(): ExtensionCdpClientApi {
    return {
      Page: this.buildDomain("Page"),
      Runtime: this.buildDomain("Runtime"),
      Network: this.buildDomain("Network"),
      DOM: this.buildDomain("DOM"),
      Input: this.buildDomain("Input"),
      Emulation: this.buildDomain("Emulation"),
      Console: this.buildDomain("Console"),
      Fetch: this.buildDomain("Fetch"),
      IO: this.buildDomain("IO"),
      close: () => this.close()
    };
  }

  /**
   * A domain namespace as a `Proxy` so that any member access yields a callable.
   * The callable is polymorphic: invoked with a single function argument it is
   * treated as an event subscription (CDP event names start lowercase and
   * `CdpPage` always passes a callback); otherwise it is a command and the
   * member name maps to `Domain.command`.
   */
  private buildDomain(domain: string) {
    const target: DomainNamespace = {};
    return new Proxy(target, {
      get: (_t, prop): DomainMember | undefined => {
        if (typeof prop !== "string") return undefined;
        const member = prop;
        // One synthetic member services both shapes; the runtime arg decides.
        const fn = (
          arg?: unknown
        ): Promise<Record<string, unknown>> | (() => void) => {
          if (typeof arg === "function") {
            return this.subscribe(
              `${domain}.${member}`,
              arg as (params: Record<string, unknown>) => void
            );
          }
          return this.sendCommand(
            `${domain}.${member}`,
            arg as Record<string, unknown> | undefined
          );
        };
        return fn as DomainMember;
      }
    });
  }

  private sendCommand(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = this.commandTimeoutMs
  ): Promise<Record<string, unknown>> {
    if (this.closed) {
      return Promise.reject(new Error("Extension CDP connection closed"));
    }
    const id = this.nextId++;
    const frame: CdpCommandFrame = {
      kind: "cdp",
      id,
      method,
      params,
      sessionId: this.sessionId
    };
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        this.updateBusy();
        log.warn(`CDP ${method} timed out after ${timeoutMs}ms`, { tabId: this.tabId });
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms. The tab may be frozen. Reload it and try again`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        resolve: (result) => { clearTimeout(timer); resolve(result); },
        reject: (err) => { clearTimeout(timer); reject(err); }
      });
      this.updateBusy();
      try {
        this.channel.send(frame);
      } catch (err) {
        this.pending.delete(id);
        this.updateBusy();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private subscribe(method: string, cb: EventListener): () => void {
    let set = this.eventListeners.get(method);
    if (!set) {
      set = new Set();
      this.eventListeners.set(method, set);
    }
    set.add(cb);
    return () => {
      const current = this.eventListeners.get(method);
      if (!current) return;
      current.delete(cb);
      if (current.size === 0) this.eventListeners.delete(method);
    };
  }

  private handleFrame(frame: ExtensionFrame): void {
    this.dispatchFrame(frame);
    this.updateBusy();
  }

  private dispatchFrame(frame: ExtensionFrame): void {
    switch (frame.kind) {
      case "cdp_result":
        this.handleResult(frame);
        break;
      case "cdp_event":
        if (frame.sessionId !== undefined && this.sessionId !== undefined && frame.sessionId !== this.sessionId) {
          break;
        }
        this.handleEvent(frame);
        break;
      case "attached":
        if (frame.sessionId !== undefined && this.sessionId !== undefined && frame.sessionId !== this.sessionId) {
          break;
        }
        log.info("Extension attached", { tabId: frame.tabId, sessionId: frame.sessionId });
        this.tabId = frame.tabId;
        this.multiSessionSupported = Boolean(this.sessionId && frame.sessionId === this.sessionId);
        this.attachResolve?.();
        this.attachResolve = null;
        this.attachReject = null;
        break;
      case "pong":
        this.awaitingPong = false;
        break;
      case "detach": {
        if (frame.sessionId !== undefined && this.sessionId !== undefined && frame.sessionId !== this.sessionId) {
          break;
        }
        const err = new Error(
          frame.reason
            ? `Extension detached: ${frame.reason}`
            : "Extension detached"
        );
        log.warn(`Extension detached: ${frame.reason ?? "(no reason)"}`, {
          pending: this.pending.size
        });
        this.attachReject?.(err);
        this.attachReject = null;
        this.attachResolve = null;
        this.rejectAll(err);
        break;
      }
      case "error": {
        if (frame.sessionId !== undefined && this.sessionId !== undefined && frame.sessionId !== this.sessionId) {
          break;
        }
        const err = new Error(frame.message);
        log.error(`Extension reported a fatal error: ${frame.message}`, {
          pending: this.pending.size
        });
        this.attachReject?.(err);
        this.attachReject = null;
        this.attachResolve = null;
        this.rejectAll(err);
        break;
      }
      default:
        // media_chunk / media_end / asset_chunk are handled by higher layers,
        // not the command/event RPC core.
        break;
    }
  }

  private handleResult(frame: CdpResultFrame): void {
    const pending = this.pending.get(frame.id);
    if (!pending) return;
    this.pending.delete(frame.id);
    this.updateBusy();
    if (frame.error) {
      log.debug(`CDP command #${frame.id} failed: ${frame.error.message}`);
      pending.reject(new Error(frame.error.message));
    } else {
      pending.resolve(frame.result ?? {});
    }
  }

  private handleEvent(frame: CdpEventFrame): void {
    const listeners = this.eventListeners.get(frame.method);
    if (!listeners || listeners.size === 0) return;
    const params = frame.params ?? {};
    for (const listener of [...listeners]) {
      listener(params);
    }
  }

  /** Tell the channel whether a command or an attach is waiting on the extension. */
  private updateBusy(): void {
    this.channel.setBusy?.(this.pending.size > 0 || this.attachResolve !== null);
  }

  private rejectAll(err: Error): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    this.updateBusy();
    for (const p of pending) p.reject(err);
  }

  private startHeartbeat(): void {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      if (this.closed) return;
      if (this.awaitingPong) {
        // No pong since the last tick: the channel is dead.
        log.warn("Heartbeat timed out — no pong; treating channel as dead", {
          pending: this.pending.size
        });
        const err = new Error("Extension CDP heartbeat timed out");
        this.stopHeartbeat();
        this.rejectAll(err);
        try {
          this.channel.close();
        } catch {
          // ignore
        }
        this.closed = true;
        return;
      }
      this.awaitingPong = true;
      try {
        this.channel.send({ kind: "ping", ts: Date.now() });
      } catch {
        // Surfaced on the next tick as a missed pong.
      }
    }, HEARTBEAT_MS);
    // Don't keep the process alive solely for the heartbeat.
    this.heartbeat.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    this.awaitingPong = false;
  }
}
