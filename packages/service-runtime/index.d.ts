/**
 * `@nodetool-ai/service-runtime` — lightweight daemon connector and native
 * runtime platform package name helper.
 *
 * Live document sessions (`timeline`, `script`, `storyboard`, `workflow`) now
 * run directly through `nodetool-daemon` `documents.live.v1` and
 * `WorkspaceDocumentBackend` (`@nodetool-ai/document-services/backend`).
 */

/** Trusted caller identity passed to {@link connectDaemon}. */
export interface DaemonIdentity {
  readonly kind: "trusted";
  readonly name: string;
}

/** Connection options forwarded to `@nodetool-ai/daemon-client`'s `DaemonClient.connect`. */
export interface DaemonConnectOptions {
  readonly dataDir?: string;
  readonly database?: string;
  readonly fileName?: string;
  readonly identity: DaemonIdentity;
  readonly want?: string[];
  readonly requireCapabilities?: readonly string[];
  readonly daemonPath?: string;
  readonly start?: boolean;
  readonly daemonArgs?: string[];
  readonly daemonVersion?: string;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly unrefWhenIdle?: boolean;
}

/** Wire limits reported in a daemon `welcome` frame. */
export interface DaemonLimits {
  readonly maxPayloadBytes: number;
  readonly maxRequests: number;
  readonly maxInboundBytes: number;
  readonly maxOutboundBytes: number;
  readonly eventQueue: number;
}

/** Daemon handshake payload returned on `daemon.welcome`. */
export interface DaemonWelcome {
  readonly protocol: number;
  readonly daemon: {
    readonly version: string;
    readonly pid: number;
    readonly instanceId: string;
  };
  readonly database: string;
  readonly vectorDatabase?: string;
  readonly dataDir: string;
  readonly session: number;
  readonly schemaVersion: string | null;
  readonly capabilities: readonly string[];
  readonly grants: Readonly<Record<string, unknown>>;
  readonly limits: DaemonLimits;
  readonly idleTimeoutMs: number;
}

/** Request options passed to `daemon.call`. */
export interface DaemonCallOptions<TWelcome = DaemonWelcome> {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly priority?: 0 | 1 | 2;
  readonly requireCapabilities?: readonly string[];
  readonly assertWelcome?: (welcome: TWelcome) => void;
}

/** Reply shape returned by `daemon.call`. */
export interface DaemonCallResult {
  readonly result: unknown;
  readonly payload?: Uint8Array;
}

/** Structural client returned by {@link connectDaemon} (compatible with `DaemonClient`). */
export interface ConnectedDaemon {
  readonly welcome: DaemonWelcome;
  readonly connected: boolean;
  readonly capabilities: ReadonlySet<string>;
  readonly instance: string;
  readonly vectorDatabase?: string;
  onReconnect(listener: () => void): () => void;
  call(
    method: string,
    params?: unknown,
    payload?: Uint8Array,
    options?: DaemonCallOptions<DaemonWelcome>
  ): Promise<DaemonCallResult>;
  close(): Promise<void>;
}

/** Connect to the local `nodetool-daemon` via `@nodetool-ai/daemon-client`. */
export function connectDaemon(options: DaemonConnectOptions): Promise<ConnectedDaemon>;

/** Return the `@nodetool-ai/native-runtime-<platform>-<arch>` package name for a supported target. */
export function binaryName(platform?: NodeJS.Platform, arch?: string): string;
