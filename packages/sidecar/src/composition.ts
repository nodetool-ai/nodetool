/**
 * The composition of the sidecar (sidecar.md section 4.1): the loopback host,
 * the daemon link, the daemon store, the tier 1 handlers on that store, the
 * feature routes of routes/, the provider tools of the MCP endpoint (mcp.ts),
 * and the polling pass of the recovery worker. The handlers and the worker are
 * the files the full server runs. The sidecar passes no webhook inbox, no
 * public URL and no callback token encryption, so recovery uses the lease
 * and the poll (section 4.4).
 */
import { createLogger } from "@nodetool-ai/config";
import { DaemonError, LOCAL_USER_ID } from "@nodetool-ai/daemon-client";
import type { DirectGenerationHost } from "@nodetool-ai/generation-services";
import type { createGenerationRecoveryWorker } from "@nodetool-ai/generation-services/recovery";
import {
  FAL_PROVIDER_ID,
  getProvider,
  loadProviderClass,
  type BaseProvider
} from "@nodetool-ai/runtime/provider-registry";
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime-core";
import type { WebSocket } from "ws";

import type { SidecarConfig } from "./config.js";
import { DaemonLink, type DaemonLinkClient, type DaemonLinkOptions } from "./daemon-link.js";
import { startHost, type SidecarHost } from "./host.js";
import type { McpContext } from "./mcp.js";
import type { ProviderBridgeContext } from "./provider-bridge.js";
import type { Redactor } from "./redact.js";
import { createSidecarRoutes, isTrpcPath, serveTrpc, type RouteContext, type SidecarRouteSet } from "./routes/index.js";
import { SidecarSession } from "./session.js";
import { sidecarStoreOf } from "./store.js";
import { wholeSourceWindow } from "./video-window.js";

const log = createLogger("nodetool.sidecar");

/** The identity the sidecar says in `hello`. */
export const SIDECAR_IDENTITY = { kind: "trusted", name: "nodetool-sidecar" } as const;

/** The daemon capabilities the sidecar requires. */
export const SIDECAR_WANT = ["rows.generic.v1"] as const;

/** The provider and model a command that names neither falls back to, as the full server's. */
export const COMMAND_DEFAULTS = { provider: "ollama", model: "gpt-oss:20b" } as const;

const RECOVERY_INTERVAL_MS = 30_000;

export interface SidecarOptions {
  config: SidecarConfig;
  /** Open the daemon connection: `DaemonClient.connect` in the program. */
  connectDaemon(): Promise<DaemonLinkClient>;
  /** The daemon's owner. Default `LOCAL_USER_ID`, the user of a local app (`app_host.cpp`). */
  ownerId?: string;
  /** The store port on a connected client. Default `sidecarStoreOf`. */
  storeOf?(client: DaemonLinkClient, ownerId: string): ProcessingContextModelInterfaces;
  /** Hides each secret the store answers in every later log line. */
  redactor?: Redactor;
  /** End the process. Called once the link has not served for 60 s. */
  exit(status: number): void;
  /** Timings of the daemon link, for tests. */
  link?: Pick<DaemonLinkOptions, "probeIntervalMs" | "probeTimeoutMs" | "giveUpAfterMs" | "retryMs">;
  recoveryIntervalMs?: number;
  /** Override the tRPC route set, for tests. */
  routes?: SidecarRouteSet;
}

export interface Sidecar {
  readonly port: number;
  /** Stop serving. A request in flight is left to recovery. */
  stop(): Promise<void>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function logError(message: string, error: unknown): void {
  log.warn(`${message}: ${messageOf(error)}`);
}

/**
 * A key of `userId` from the daemon's secrets, or null. Later log lines hide
 * its value. A stored value that does not decrypt with the master key counts
 * as not set, as the server's resolveSecret treats it, so one bad secret does
 * not fail every provider.
 */
export function storeSecret(
  store: ProcessingContextModelInterfaces,
  userId: string,
  redactor?: Redactor
): (key: string) => Promise<string | null> {
  const reported = new Set<string>();
  return async (key) => {
    let value: string | null;
    try {
      value = (await store.getSecret?.({ userId, key })) ?? null;
    } catch (error) {
      if (!(error instanceof DaemonError && error.code === "corrupt")) throw error;
      if (!reported.has(key)) {
        reported.add(key);
        log.warn("A stored secret does not decrypt and counts as not set", { key });
      }
      return null;
    }
    redactor?.add(value);
    return value;
  };
}

/**
 * The provider resolver: each key comes from the daemon's secrets, then the
 * environment. With `falOrigin`, fal calls go to that loopback fal of a test.
 */
export function providerResolver(
  store: ProcessingContextModelInterfaces,
  redactor?: Redactor,
  falOrigin?: string
): (providerId: string, userId: string) => Promise<BaseProvider> {
  return async (providerId, userId) => {
    const secret = storeSecret(store, userId, redactor);
    if (providerId === FAL_PROVIDER_ID && falOrigin) {
      const FalCtor: new (
        secrets: Record<string, unknown>,
        options?: { origin?: string }
      ) => BaseProvider = await loadProviderClass(FAL_PROVIDER_ID);
      return new FalCtor({ FAL_API_KEY: (await secret("FAL_API_KEY")) ?? "" }, { origin: falOrigin });
    }
    return getProvider(providerId, secret);
  };
}

/** The sidecar's side of the direct generation handlers. */
export function generationHost(
  store: ProcessingContextModelInterfaces,
  ownerId: string,
  resolveProvider: DirectGenerationHost["resolveProvider"],
  registerAbort: DirectGenerationHost["registerAbort"]
): DirectGenerationHost {
  return {
    store,
    requireUserId: () => ownerId,
    resolveProvider,
    registerAbort,
    logError,
    // No public address: no fal webhook and no callback token to encrypt.
    callbacks: { publicUrl: null },
    durable: true,
    // No native media module: a video edit sends the whole source or nothing.
    trimVideoWindow: wholeSourceWindow
  };
}

interface Connected {
  store: ProcessingContextModelInterfaces;
  resolveProvider: (providerId: string, userId: string) => Promise<BaseProvider>;
  routes: RouteContext;
  mcp: McpContext;
  providerBridge: ProviderBridgeContext;
}

/**
 * Listen first, then connect to the daemon: `GET /health` answers 503 until
 * the daemon connection serves. Rejects when the port cannot be bound.
 */
export async function startSidecar(options: SidecarOptions): Promise<Sidecar> {
  const ownerId = options.ownerId ?? LOCAL_USER_ID;
  const storeOf = options.storeOf ?? ((client, owner) => sidecarStoreOf(client, owner));
  let connected: Connected | null = null;
  let recoveryTimer: NodeJS.Timeout | undefined;
  let stopped = false;
  let stopping: Promise<void> | null = null;

  const onConnection = (socket: WebSocket): void => {
    if (connected === null) {
      socket.close(1013, "The sidecar is not connected to the daemon yet");
      return;
    }
    const { store, resolveProvider, providerBridge } = connected;
    const aborts = new Set<AbortController>();
    const registerAbort = (controller: AbortController): (() => void) => {
      aborts.add(controller);
      return () => {
        aborts.delete(controller);
      };
    };
    const session = new SidecarSession(
      socket,
      async (self) => {
        const [{ Tier1Commands }, { DirectGenerationService }] = await Promise.all([
          import("./commands.js"),
          import("@nodetool-ai/generation-services")
        ]);
        const generations = new DirectGenerationService(
          generationHost(store, ownerId, resolveProvider, registerAbort)
        );
        return new Tier1Commands({
          store,
          userId: ownerId,
          generations,
          defaults: COMMAND_DEFAULTS,
          send: (message) => self.send(message),
          setMode: (mode) => self.setMode(mode),
          logError
        });
      },
      logError,
      async (self) => {
        const { ProviderWsBridge } = await import("./provider-bridge.js");
        return new ProviderWsBridge(providerBridge, (message) => self.send(message), logError);
      }
    );
    // A dropped socket stops the text calls still waiting on a provider, as
    // on the full server. A `generate_media` keeps running, and the client
    // asks `lookup_generations` for it.
    socket.on("close", () => {
      for (const controller of aborts) controller.abort();
      aborts.clear();
    });
    void session.run();
  };

  const runRecovery = (worker: ReturnType<typeof createGenerationRecoveryWorker>): void => {
    void worker
      .runOnce()
      .then((result) => {
        if (result.polledAttempts > 0 || result.completed > 0 || result.failed > 0) {
          log.info("Generation recovery pass", result);
        }
      })
      .catch((error: unknown) => logError("Generation recovery failed", error));
  };

  const onConnected = (client: DaemonLinkClient): void => {
    const store = storeOf(client, ownerId);
    const falOrigin = options.config.falOrigin;
    const resolveProvider = providerResolver(store, options.redactor, falOrigin);
    const secret = storeSecret(store, ownerId, options.redactor);
    connected = {
      store,
      resolveProvider,
      routes: { store, userId: ownerId, secret },
      mcp: { store, userId: ownerId, secret, resolveProvider },
      providerBridge: { store, userId: ownerId, secret, resolveProvider }
    };
    clearInterval(recoveryTimer);
    recoveryTimer = undefined;
    void import("@nodetool-ai/generation-services/recovery")
      .then(({ createFalRecoveryQueueProvider, createGenerationRecoveryWorker }) => {
        if (stopped || connected?.store !== store) return;
        const worker = createGenerationRecoveryWorker(store, {
          userId: ownerId,
          ...(falOrigin && { provider: createFalRecoveryQueueProvider(store, { origin: falOrigin }) })
        });
        runRecovery(worker);
        recoveryTimer = setInterval(() => runRecovery(worker), options.recoveryIntervalMs ?? RECOVERY_INTERVAL_MS);
        recoveryTimer.unref();
      })
      .catch((error: unknown) => logError("Generation recovery failed to load", error));
    log.info("Connected to the daemon");
  };

  const link = new DaemonLink({
    ...options.link,
    connect: () => options.connectDaemon(),
    onConnected,
    onGiveUp: (reason) => {
      log.error(`The daemon connection was not restored in time, exiting: ${reason}`);
      void stop().finally(() => options.exit(1));
    },
    log: (message) => log.info(message)
  });

  const routeSet = options.routes ?? createSidecarRoutes();
  const host: SidecarHost = await startHost({
    port: options.config.port,
    token: options.config.token,
    healthy: () => link.healthy,
    onConnection,
    serveHttp: (request, response, url) => {
      if (url.pathname === "/mcp") {
        void import("./mcp.js")
          .then(({ serveMcp }) => serveMcp(request, response, connected?.mcp ?? null, logError))
          .catch((error: unknown) => {
            logError("MCP endpoint failed to load", error);
            if (!response.headersSent) {
              response.writeHead(500, { "content-type": "application/json" });
              response.end(JSON.stringify({ error: "MCP endpoint unavailable" }));
            }
          });
        return true;
      }
      if (!isTrpcPath(url)) return false;
      void serveTrpc(request, response, url, routeSet.routes, connected?.routes ?? null, logError).catch(
        (error: unknown) => {
          logError("tRPC request failed", error);
          if (!response.headersSent && !response.writableEnded && !response.destroyed) {
            response.writeHead(500, { "content-type": "application/json" });
            response.end(JSON.stringify({ error: "Internal server error" }));
          }
        }
      );
      return true;
    },
    log: (message) => log.warn(message)
  });
  log.info(`Listening on 127.0.0.1:${host.port}`);
  link.start();

  function stop(): Promise<void> {
    stopped = true;
    stopping ??= (async () => {
      clearInterval(recoveryTimer);
      await routeSet.close().catch((error: unknown) => logError("Failed to close sidecar routes", error));
      await host.close();
      await link.stop();
    })();
    return stopping;
  }

  return { port: host.port, stop };
}
