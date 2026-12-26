/**
 * The sidecar's connection to the daemon of its data folder, and whether
 * that connection serves. `GET /health` answers 200 only while it does, and
 * the sidecar exits when it cannot be restored for 60 s (contract D).
 *
 * The daemon client reconnects by itself while calls wait, and starts the
 * daemon again when none listens. The link sends `daemon.status` at an
 * interval: an answer, also an error answer, proves the connection. A
 * failure of the client itself (`offline`, `timeout`, a failed start) does
 * not. The probe has priority 0, so the client sends it on the credit it
 * keeps for that priority while other calls wait in the daemon, such as
 * `secrets.get` calls while the master key waits for a keychain prompt.
 */
import { ClientErrorCode, DaemonError, type CallOptions } from "@nodetool-ai/daemon-client";

/** The part of a `DaemonClient` the sidecar uses. */
export interface DaemonLinkClient {
  call(
    method: string,
    params?: unknown,
    payload?: Uint8Array,
    options?: CallOptions
  ): Promise<{ result: unknown; payload?: Uint8Array }>;
  close(): Promise<void>;
}

export interface DaemonLinkOptions {
  /** Open the connection: `DaemonClient.connect` in the sidecar. */
  connect(): Promise<DaemonLinkClient>;
  /** Called once, with the first connection. */
  onConnected(client: DaemonLinkClient): void;
  /** Called once, when the link has not served for {@link giveUpAfterMs}. */
  onGiveUp(reason: string): void;
  /** Report a change of state, without secrets. */
  log?(message: string): void;
  probeIntervalMs?: number;
  probeTimeoutMs?: number;
  /** How long a first connect is retried, and a lost link waited for. Default 60 s. */
  giveUpAfterMs?: number;
  /** The wait between two failed first connects. */
  retryMs?: number;
  now?: () => number;
}

const CLIENT_CODES = new Set<string>(Object.values(ClientErrorCode));

/** Whether `error` means the daemon did not answer, as opposed to an error answer of the daemon. */
export function isLinkFailure(error: unknown): boolean {
  return !(error instanceof DaemonError) || CLIENT_CODES.has(error.code);
}

function messageOf(error: unknown): string {
  if (error instanceof DaemonError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

/**
 * Single-threaded: every method runs on the event loop. The link owns the
 * client it connects and closes it in {@link stop}.
 */
export class DaemonLink {
  private client: DaemonLinkClient | null = null;
  private serving = false;
  /** When the link last served, or when it started before the first connection. */
  private lastServed: number;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private gaveUp = false;
  private readonly probeIntervalMs: number;
  private readonly probeTimeoutMs: number;
  private readonly giveUpAfterMs: number;
  private readonly retryMs: number;
  private readonly now: () => number;

  constructor(private readonly options: DaemonLinkOptions) {
    this.probeIntervalMs = options.probeIntervalMs ?? 5_000;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 5_000;
    this.giveUpAfterMs = options.giveUpAfterMs ?? 60_000;
    this.retryMs = options.retryMs ?? 1_000;
    this.now = options.now ?? (() => performance.now());
    this.lastServed = this.now();
  }

  /** Whether the daemon answered the last connect or probe. */
  get healthy(): boolean {
    return this.serving;
  }

  start(): void {
    void this.connectOnce();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    const client = this.client;
    this.client = null;
    this.serving = false;
    await client?.close().catch(() => undefined);
  }

  private schedule(delayMs: number, next: () => Promise<void>): void {
    if (this.stopped || this.gaveUp) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void next();
    }, delayMs);
  }

  private failed(reason: string): boolean {
    if (this.stopped) return true;
    if (this.serving) {
      this.options.log?.(`The daemon connection is lost: ${reason}`);
    }
    this.serving = false;
    if (this.now() - this.lastServed < this.giveUpAfterMs) return false;
    this.gaveUp = true;
    this.options.onGiveUp(reason);
    return true;
  }

  private served(): void {
    if (this.stopped) return;
    if (!this.serving) this.options.log?.("The daemon connection serves");
    this.serving = true;
    this.lastServed = this.now();
  }

  private async connectOnce(): Promise<void> {
    if (this.stopped) return;
    let client: DaemonLinkClient;
    try {
      client = await this.options.connect();
    } catch (error) {
      if (this.stopped) return;
      if (!this.failed(messageOf(error))) {
        this.schedule(this.retryMs, () => this.connectOnce());
      }
      return;
    }
    if (this.stopped) {
      await client.close().catch(() => undefined);
      return;
    }
    this.client = client;
    this.served();
    this.options.onConnected(client);
    this.schedule(this.probeIntervalMs, () => this.probe());
  }

  private async probe(): Promise<void> {
    const client = this.client;
    if (this.stopped || client === null) return;
    try {
      await client.call("daemon.status", {}, undefined, { timeoutMs: this.probeTimeoutMs, priority: 0 });
      if (this.stopped) return;
      this.served();
    } catch (error) {
      if (this.stopped) return;
      if (!isLinkFailure(error)) {
        this.served();
      } else if (this.failed(messageOf(error))) {
        return;
      }
    }
    this.schedule(this.probeIntervalMs, () => this.probe());
  }
}
