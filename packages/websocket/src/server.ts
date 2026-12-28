#!/usr/bin/env node
/**
 * NodeTool WebSocket + HTTP server entry point — Fastify edition.
 *
 * TLS: set TLS_CERT and TLS_KEY to paths of cert.pem / key.pem.
 *      An HTTP→HTTPS redirect server starts on port 80 when TLS is active.
 * Connect the CLI with: npm run chat -- --url ws://localhost:7777/ws
 */

import {
  ensureRunTraceTelemetry,
  startGenerationReconcileWorker,
  sweepInterruptedGenerations
} from "@nodetool-ai/execution";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { flushCompileCache } from "node:module";
import crypto from "node:crypto";
import {
  createLogger,
  configureLogging,
  getDefaultDbPath,
  getDefaultVectorstoreDbPath,
  getPostgresDatabaseUrl,
  loadEnvironment,
  applyRuntimeEnv,
  oauthGrantMaxAgeMs,
  withheldServerCredentials
} from "@nodetool-ai/config";
import {
  bootstrapNodeRegistry,
  mergePythonBridgeMetadata
} from "./node-registry-setup.js";
import { corsOriginDelegate } from "./cors.js";
import { zipExtensionDist } from "./lib/extension-dist.js";
import {
  isExtensionBridgeAvailable,
  isExtensionBridgeRoute,
  registerExtensionBridgeRoutes,
  setExtensionBridgePort
} from "./lib/extension-bridge.js";
import {
  isPublicAuthExemptRoute,
  isStaticAppRequest,
  routedPathname
} from "./lib/public-routes.js";
import {
  matchesServerAuthToken,
  resolveServerAuthToken
} from "./lib/server-auth-token.js";
import {
  isWebSocketUpgrade,
  denyUnauthorized,
  denyWithStatus,
  denyDraining
} from "./lib/ws-upgrade.js";
import { enforceAccountStatus } from "./lib/user-directory.js";
import { installQuotaLedger } from "./quota-gate.js";
import { getInstanceId } from "./lib/instance-id.js";
import {
  resourceChangeBus,
  startResourceChangeFeeds,
  stopResourceChangeFeeds
} from "./lib/resource-change-bus.js";
import {
  reconcileLibraryIndex,
  setLibraryIndexMaintained,
  startLibraryIndexWrites
} from "@nodetool-ai/search-services";
import {
  isSearchIndexerProcess,
  runSearchIndexerProcess,
  installLibraryQueryEmbedder,
  searchIndexerMode,
  superviseSearchIndexer,
  type SearchIndexerSupervisor
} from "./search-indexer.js";
import { isDraining, startDrain, onDrain } from "./drain.js";
import { chatTurnRegistry } from "./chat-turn-registry.js";
import { jobRunRegistry } from "./job-run-registry.js";
import { replayUpgradeToOwner } from "./lib/fly-replay.js";
import { startJobCancelPoller } from "./job-control.js";
import {
  resolveTrustLocalhost,
  isLoopbackAddress,
  parseTrustedProxies,
  parseTrustedLocalNetworks,
  isTrustedLocalAddress,
  parseAllowedHosts,
  isLocalHostHeader
} from "./lib/localhost-trust.js";
import { registerHttpTracing } from "./lib/http-tracing.js";
import {
  LOCAL_CLIENT_TOKEN_HEADER,
  isLocalClientRequest
} from "./lib/local-client-origin.js";
import {
  shutdownTelemetry,
  createPythonBridge,
  WebsocketPythonBridge,
  SwappableBridge,
  logPythonWorkerStderr,
  type ModelDownloadUpdate
} from "@nodetool-ai/runtime";
import { deriveKey, getMasterKey, initMasterKey } from "@nodetool-ai/security";
import { setDefaultModelInterfaces } from "@nodetool-ai/runtime";
import { startProjectFolderMigration } from "@nodetool-ai/project-services/project-folder-migration";
import { setWorkflowFileNodeRegistry } from "@nodetool-ai/project-services/workflow-file";
// Install the file sync of each document kind.
import "@nodetool-ai/project-services/timeline-file";
import "@nodetool-ai/project-services/storyboard-file";
import "@nodetool-ai/project-services/script-file";
import "@nodetool-ai/project-services/app-file";
import "@nodetool-ai/project-services/js-script-file";
import "@nodetool-ai/project-services/sketch-file";
import {
  resolveSessionModelInterfaces,
  setActiveDaemonStoreClient
} from "./session/model-interfaces.js";
import {
  WorkerManager,
  attachWorkerActivityHeartbeat,
  startReaper,
  type WorkerConnection
} from "@nodetool-ai/compute";
import {
  DaemonCapability,
  DaemonClient,
  hasDaemonBinaryOrThrow
} from "@nodetool-ai/daemon-client";
import {
  getSecret,
  getRegisteredRunTrace,
  AccessToken,
  closeDb,
  getRawDb,
  getWorkerProfile,
  initDaemonDb,
  initDb,
  initPostgresDb,
  MigrationRunner,
  openResourceChangeChannelWithFallback,
  isAccessToken,
  McpOauthClient,
  runSeeds,
  SQLiteMigrationAdapter,
  parseStorageAllowance,
  setDocumentRetentionDays,
  setStorageAllowanceBytes
} from "@nodetool-ai/models";
import {
  resetDefaultStore,
  setDefaultVectorDaemonClient
} from "@nodetool-ai/vectorstore";
import {
  LOCAL_DAEMON_OWNER_ID,
  enforceDaemonSingleUserOwner,
  isSingleUserLocalDeployment,
  resolveDaemonTriggerOwnership,
  selectServerDatabaseBackend,
  shouldUseDaemonVectorStore,
  startDaemonChangeFeedBridge,
  startDaemonModelFlushBridge,
  type DaemonChangeFeedBridge,
  type DaemonModelFlushBridge,
  type DaemonTriggerOwnership
} from "./lib/local-daemon-mode.js";
import { setExternalAssetsSingleUserLocal } from "./lib/external-assets.js";
import {
  initGamePlaySigningKeyForDaemon,
  setGamePlaySigningKey
} from "./lib/game-play-token.js";
import {
  runStartupSqliteMigration,
  type CloseableSqliteHandle
} from "./lib/startup-migration.js";
import {
  WriterLockBusyError,
  classifySqliteTarget,
  resolveCanonicalDbLocation,
  tryAcquireWriterLockDetailed,
  type WriterLockHandle,
  type WriterLockLossControl
} from "@nodetool-ai/config/writer-lock";
import { formatWriterLockBusySignal } from "@nodetool-ai/config/writer-lock-signal";
import { cleanupBlobs } from "@nodetool-ai/asset-services/blob-store";
import { startTransferPlacementSweeper } from "@nodetool-ai/project-services/transfer-files";
import {
  DELETED_DOCUMENT_RETENTION_DAYS,
  purgeDueDeletedDocuments
} from "./lib/deleted-documents.js";
import { isCloudProfile } from "./lib/cloud-profile.js";
import {
  applyHfEndpointSetting,
  applyTransformersJsCacheSetting,
  resolveWorkerSettingsEnv
} from "@nodetool-ai/project-services/worker-settings-env";
import {
  isLocalMcpSession,
  isMcpHttpEnabled,
  MCP_ENABLE_FLAG
} from "./lib/mcp-mount.js";
import { mcpBearerChallenge } from "./oauth/gate.js";
import { decideOauthBearer } from "./oauth/bearer.js";
import { registerPythonProviders, relayWorkerDownload } from "./models-api.js";
import { createProviderRegistrar } from "./python-bridge-gate.js";
import { syncCustomProviderRegistry } from "./custom-providers.js";
import { runScheduledStorageCleanup } from "./storage-retention.js";
import { createGenerationRecoveryWorker } from "./generation-recovery.js";
import { sweepInterruptedJobs } from "./interrupted-jobs.js";

/** User id the auth middleware assigns in local (no-account) mode. */
const LOCAL_USER_ID = "1";
/** How long an MCP OAuth client nobody ever approved is kept before the
 * periodic cleanup deletes it. */
const UNUSED_OAUTH_CLIENT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
import { clearAssetBackendResolver } from "@nodetool-ai/asset-services/backend";
import { setLocalSqliteLockLocality } from "@nodetool-ai/asset-services/local-sqlite-lock";
import {
  connectServerAssetBackend,
  createServerWorkspaceAssetBackend,
  installServerAssetBackendResolver,
  type ServerAssetBackendHandle
} from "./lib/asset-backend.js";
import {
  clearServerDocumentBackendResolver,
  connectServerDocumentBackend,
  createServerWorkspaceDocumentBackend,
  flushPendingDocumentMaterializations,
  installServerDocumentBackendResolver,
  type ServerDocumentBackendHandle
} from "./lib/document-backend.js";
import type { SdkV1RouteApiOptions } from "./routes/sdk-v1.js";
import { TRPC_MAX_BATCH_SIZE } from "@nodetool-ai/protocol";
import { handleMcpHttpRequest } from "./mcp-server.js";
import { reportElectronMainProcessType } from "./lib/electron-process-type.js";

import Fastify, { type FastifyInstance } from "fastify";
import fastifyWebSocket from "@fastify/websocket";
import fastifyCors from "@fastify/cors";
import fastifyRateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { notifyPythonBridgeResourceChanges } from "./python-bridge-resource-events.js";
import {
  SupabaseAuthProvider,
  LocalAuthProvider,
  DelegatedTokenProvider,
  isDelegatedToken,
  AppSessionTokenProvider,
  GuestSessionTokenProvider,
  isAppSessionToken,
  OidcSessionTokenProvider,
  OidcClient,
  isOidcSessionToken,
  readOidcConfig,
  FileUserManager
} from "@nodetool-ai/auth";
import {
  fastifyTRPCPlugin,
  type FastifyTRPCPluginOptions
} from "@trpc/server/adapters/fastify";
import { appRouter, type AppRouter } from "./trpc/router.js";
import { createContextFactory } from "./trpc/context.js";
import {
  compressJsonResponse,
  compressTrpcPayload
} from "./lib/trpc-compression.js";
import type { WorkerHealth } from "./trpc/context.js";
import {
  getHttpRateLimitConfig,
  rateLimitKey,
  isRateLimitExempt
} from "./lib/http-rate-limit.js";

import {
  createTriggerWebhookRoute,
  startTriggerServices,
  triggersEnabled
} from "./triggers/boot.js";

import websocketPlugin from "./plugins/websocket.js";
import healthRoute, {
  INSTANCE_NONCE_HEADER,
  INSTANCE_PROOF_HEADER,
  getVersion,
  isValidInstanceNonce
} from "./routes/health.js";
import {
  createServerDiscoveryController
} from "./lib/server-instance.js";
import configRoute, { describeMissingAnonKey } from "./routes/config.js";
import syncCapabilitiesRoute from "./routes/sync-capabilities.js";
import oidcAuthRoutes from "./routes/oidc-auth.js";
import { createAnalyticsRoute } from "./routes/analytics.js";
import assetsRoutes from "./routes/assets.js";
import timelineFontRoutes from "./routes/timeline-fonts.js";
import sdkV1Routes from "./routes/sdk-v1.js";
import workflowsRoutes from "./routes/workflows.js";
import presetRoutes from "./routes/presets.js";
import nodesRoutes from "./routes/nodes.js";
import storageRoutes from "./routes/storage.js";
import transferRoutes from "./routes/transfers.js";
import receiveRoutes from "./routes/receive.js";
import openaiRoutes from "./routes/openai.js";
import oauthRoutes from "./routes/oauth.js";
import { oauthAsRoutes } from "./routes/oauth-as.js";
import {
  isSdkV1AuthenticationRequired,
  isSdkV1DiscoveryRequest
} from "./sdk/sdk-route-policy.js";
import { createNodeToolSdkV1CapabilitiesProvider } from "./sdk/sdk-runtime-capabilities-service.js";
import { createSdkV1ModelDownloadService } from "./sdk/sdk-model-download-service.js";
import {
  getSdkV1ModelCatalog,
  SdkModelCatalogServiceError
} from "./sdk/sdk-model-catalog-service.js";
import type { UnifiedModel } from "@nodetool-ai/protocol";
import { unifiedModel } from "@nodetool-ai/protocol/api-schemas/models.js";
import { createNodeToolSdkV1PreflightService } from "./sdk/sdk-preflight-service.js";
import { createSdkV1ExecutionTargetReadiness } from "./sdk/sdk-execution-target-readiness.js";
import { SdkLiveRunnerRegistry } from "./sdk/sdk-live-runner-registry.js";
import { createSdkV1Service } from "./sdk/sdk-v1-service.js";
import { createSdkV1ImplementationBoundary } from "./sdk/sdk-v1-handler-map.js";
import { createSdkV1TemporaryAssetService } from "./sdk/sdk-temporary-asset-service.js";
import { getAssetAdapter, getTempAdapter } from "@nodetool-ai/asset-services/storage";
import { FrontendRendererRegistry } from "./frontend-renderer-registry.js";
import workspaceRoutes from "./routes/workspace.js";
import {
  initWorkspaceChangeEvents,
  initWorkspaceStorage
} from "./lib/workflow-workspace.js";
import { startThumbnailBackfillSweep } from "./lib/thumbnail-repair.js";
import filesRoutes from "./routes/files.js";
import collectionsRoutes from "./routes/collections.js";
import applicationsRoutes from "./routes/applications.js";
import appRunsRoutes from "./routes/app-runs.js";
import runSpansRoutes from "./routes/run-spans.js";
import publicAppRoutes from "./routes/public-apps.js";
import publicSharedWorkflowRoutes from "./routes/public-shared-workflows.js";
import publicSharedStoryboardRoutes from "./routes/public-shared-storyboards.js";
import guestAccessRoutes from "./routes/guest-access.js";
import { decideGuestBearer, guestOfMediaRead } from "./lib/guest-access.js";
import { guestSessionSigningKey } from "./lib/guest-links.js";
import { appDeploymentsEnabled } from "./lib/app-deployment-service.js";
import accountRoutes from "./routes/account.js";
import jsScriptsRoutes from "./routes/js-scripts.js";
import timelineAnimationRoutes from "./routes/timeline-animations.js";
import timelineAudioBakeRoutes from "./routes/timeline-audio-bake.js";
import timelineIsolateSubjectRoutes from "./routes/timeline-isolate-subject.js";
import timelineTrackObjectRoutes from "./routes/timeline-track-object.js";
import storyboardsRoutes from "./routes/storyboards.js";
import gamesRoutes from "./routes/games.js";
import timelinesRoutes from "./routes/timelines.js";
import projectArchiveRoutes from "./routes/project-archive.js";
import documentsRoutes from "./routes/documents.js";
import sandboxModulesRoutes from "./routes/sandbox-modules.js";
import falCreditsRoute from "./routes/fal-credits.js";
import falPricingRoute from "./routes/fal-pricing.js";
import falPricingEstimateRoute from "./routes/fal-pricing-estimate.js";
import kieCreditsRoute from "./routes/kie-credits.js";
import kiePricingRoute from "./routes/kie-pricing.js";
import kieWebhookRoute from "./routes/kie-webhook.js";
import falWebhookRoute from "./routes/fal-webhook.js";
import atlasCloudWebhookRoute from "./routes/atlascloud-webhook.js";
import { createIntegrationRoutes } from "./routes/integrations.js";
import { isString } from "./lib/wire-values.js";
import {
  logTrpcRequestError,
  traceTrpcRequestError
} from "./trpc/error-logging.js";
import { captureError, startErrorTraceMaintenance } from "@nodetool-ai/error-trace-services";
import { detectPipMetadataRoots } from "./lib/python-metadata-roots.js";
import { getSetting } from "./settings-registry.js";
import { loadBundledPackSource, setDefaultPackSource, type PackSource } from "./pack-source.js";

export type ServerTeardownState =
  | "idle"
  | "tearing_down"
  | "awaiting_db_close"
  | "awaiting_indexer_exit"
  | "awaiting_discovery_cleanup"
  | "awaiting_writer_lock_release"
  | "completed";

const TEARDOWN_RECOVERY_STATES: ReadonlySet<ServerTeardownState> = new Set([
  "awaiting_db_close",
  "awaiting_indexer_exit",
  "awaiting_discovery_cleanup",
  "awaiting_writer_lock_release"
]);

/** True while teardown holds `writer.lock` and discovery, waiting to retry a failed step. */
export function isAwaitingTeardownRecovery(state: ServerTeardownState): boolean {
  return TEARDOWN_RECOVERY_STATES.has(state);
}

export interface StopBackgroundWorkOptions {
  /**
   * False on `writer.lock` loss so background cleanup stops file watchers
   * without persisting catch-up cursors to SQLite (`A1R6-1`).
   */
  readonly persistCursors: boolean;
  /**
   * Live predicate reflecting current ownership/cursor-persistence state so
   * lock loss arriving mid-teardown immediately revokes cursor persistence
   * even when normal teardown started with `persistCursors: true` (`A1R7-5`).
   */
  readonly shouldPersistCursors: () => boolean;
}

export interface ServerTeardownCoordinatorDeps {
  readonly markShuttingDown: () => void;
  readonly stopBackgroundWork?: (options: StopBackgroundWorkOptions) => Promise<void> | void;
  readonly closeParentDb: () => Promise<void>;
  readonly stopSearchIndexer: () => Promise<void>;
  readonly isSearchIndexerRunning?: () => boolean;
  readonly onSearchIndexerExit?: (listener: () => void) => () => void;
  readonly closeDiscovery: () => Promise<void>;
  readonly releaseWriterLock: () => Promise<void>;
  readonly onComplete?: () => void;
  readonly requestExit?: (code: number) => void;
  readonly onError?: (stage: string, err: unknown) => void;
  /** Optional retry interval (ms) while awaiting indexer exit or discovery cleanup. */
  readonly retryIntervalMs?: number;
}

export interface ServerTeardownRunOptions {
  /** If set, invoke `requestExit(exitCode)` ONLY AFTER teardown reaches `completed`. */
  readonly exitCode?: number;
  /**
   * True on unexpected `writer.lock` loss (`A1R6-1`): initiates `closeParentDb()`
   * and `stopSearchIndexer()` synchronously on tick 0 BEFORE awaiting background
   * work, and stops background watchers with `persistCursors: false`.
   */
  readonly lockLost?: boolean;
}

export interface ServerTeardownCoordinator {
  readonly state: ServerTeardownState;
  getState(): ServerTeardownState;
  readonly completed: Promise<void>;
  beginShutdown(): void;
  setPendingExitCode(code: number): void;
  run(options?: ServerTeardownRunOptions): Promise<void>;
}

/**
 * Cohesive single-writer teardown state machine (`A1R5-5`, `A1R6-1`, `A1R6-10`).
 *
 * Enforces mandatory teardown ordering across `app.close()`, `SIGINT`/`SIGTERM`,
 * startup failure, and unexpected `writer.lock` loss:
 * 1. Synchronously marks shutdown & cancels search-indexer restarts.
 * 2. On `writer.lock` loss (`lockLost: true`), initiates `closeParentDb()` and
 *    `stopSearchIndexer()` synchronously on tick 0 BEFORE background watcher
 *    cleanup, stopping watchers with `persistCursors: false`.
 * 3. Closes parent SQLite and stops the search-indexer child while `writer.lock`
 *    remains held.
 * 4. If stopping the indexer fails (e.g. `EPERM`), transitions to
 *    `awaiting_indexer_exit`: keeps discovery, `writer.lock`, teardown listeners,
 *    and an active event-loop keepalive alive until the child exits (or a retry
 *    succeeds), NEVER exiting early or losing recovery after a consumed Fastify
 *    `onClose` hook.
 * 5. Once confirmed exited: closes discovery (transitioning to
 *    `awaiting_discovery_cleanup` and holding `writer.lock` if removal fails
 *    with e.g. `EACCES` or contention), releases `writer.lock` LAST, removes
 *    process listeners, marks `completed`, and only then permits exit.
 */
export function createServerTeardownCoordinator(
  deps: ServerTeardownCoordinatorDeps
): ServerTeardownCoordinator {
  let state: ServerTeardownState = "idle";
  let activeAttempt: Promise<void> | null = null;
  let pendingExitCode: number | null = null;
  let exitRequested = false;
  let backgroundWorkPromise: Promise<void> | null = null;
  let cursorPersistenceRevoked = false;
  let parentDbClosed = false;
  let activeParentDbClosePromise: Promise<void> | null = null;
  let indexerStopped = false;
  let activeIndexerStopPromise: Promise<void> | null = null;
  let indexerExitUnsub: (() => void) | null = null;
  let keepAliveTimer: NodeJS.Timeout | null = null;
  const retryIntervalMs = deps.retryIntervalMs ?? 250;
  let resolveCompleted!: () => void;
  const completed = new Promise<void>((res) => {
    resolveCompleted = res;
  });

  const recordExitCode = (code: number): void => {
    if (pendingExitCode === null) {
      pendingExitCode = code;
    } else if (pendingExitCode === 0 && code !== 0) {
      pendingExitCode = code;
    }
  };

  const clearHoldResources = (): void => {
    if (indexerExitUnsub) {
      const unsub = indexerExitUnsub;
      indexerExitUnsub = null;
      try {
        unsub();
      } catch {
        // ignore unsubscribe errors
      }
    }
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
  };

  const ensureKeepAlive = (): void => {
    if (keepAliveTimer) return;
    // Keep the event loop alive while awaiting confirmed indexer child exit or
    // pending discovery cleanup so Node cannot exit early and drop the
    // `writer.lock` helper pipe (`A1R5-5`, `A1R6-10`).
    keepAliveTimer = setInterval(() => {
      if (
        state === "awaiting_indexer_exit" &&
        deps.isSearchIndexerRunning &&
        !deps.isSearchIndexerRunning()
      ) {
        void run().catch(() => undefined);
      } else if (
        state === "awaiting_db_close" ||
        state === "awaiting_discovery_cleanup" ||
        state === "awaiting_writer_lock_release"
      ) {
        void run().catch(() => undefined);
      }
    }, retryIntervalMs);
  };

  const maybeTriggerExit = (): void => {
    if (state === "completed" && pendingExitCode !== null && !exitRequested) {
      exitRequested = true;
      deps.requestExit?.(pendingExitCode);
    }
  };

  const armIndexerExitRecovery = (): void => {
    if (!indexerExitUnsub && deps.onSearchIndexerExit) {
      indexerExitUnsub = deps.onSearchIndexerExit(() => {
        if (state === "awaiting_indexer_exit") {
          void run().catch(() => undefined);
        }
      });
    }
    if (deps.isSearchIndexerRunning && !deps.isSearchIndexerRunning()) {
      queueMicrotask(() => {
        if (state === "awaiting_indexer_exit") {
          void run().catch(() => undefined);
        }
      });
    }
  };

  const initiateParentDbCloseSync = (): Promise<void> => {
    if (parentDbClosed) {
      return Promise.resolve();
    }
    if (!activeParentDbClosePromise) {
      let closing: Promise<void>;
      try {
        closing = Promise.resolve(deps.closeParentDb());
      } catch (err) {
        closing = Promise.reject(err);
      }
      const tracked: Promise<void> = closing.then(
        () => {
          parentDbClosed = true;
          if (activeParentDbClosePromise === tracked) {
            activeParentDbClosePromise = null;
          }
        },
        (err) => {
          if (activeParentDbClosePromise === tracked) {
            activeParentDbClosePromise = null;
          }
          throw err;
        }
      );
      tracked.catch(() => undefined);
      activeParentDbClosePromise = tracked;
    }
    return activeParentDbClosePromise;
  };

  const initiateSearchIndexerStopSync = (): Promise<void> => {
    if (indexerStopped) {
      return Promise.resolve();
    }
    if (!activeIndexerStopPromise) {
      let stopping: Promise<void>;
      try {
        stopping = Promise.resolve(deps.stopSearchIndexer());
      } catch (err) {
        stopping = Promise.reject(err);
      }
      const tracked: Promise<void> = stopping.then(
        () => {
          indexerStopped = true;
          if (activeIndexerStopPromise === tracked) {
            activeIndexerStopPromise = null;
          }
        },
        (err) => {
          if (activeIndexerStopPromise === tracked) {
            activeIndexerStopPromise = null;
          }
          throw err;
        }
      );
      tracked.catch(() => undefined);
      activeIndexerStopPromise = tracked;
    }
    return activeIndexerStopPromise;
  };

  const initiateBackgroundWorkOnce = (persistCursors: boolean): Promise<void> => {
    if (!persistCursors) {
      cursorPersistenceRevoked = true;
    }
    if (!backgroundWorkPromise) {
      const shouldPersist = (): boolean => !cursorPersistenceRevoked;
      backgroundWorkPromise = Promise.resolve()
        .then(() =>
          deps.stopBackgroundWork?.({
            persistCursors: shouldPersist(),
            shouldPersistCursors: shouldPersist
          })
        )
        .catch((err) => {
          deps.onError?.("stopBackgroundWork", err);
        });
    }
    return backgroundWorkPromise;
  };

  const run = (options: ServerTeardownRunOptions = {}): Promise<void> => {
    if (options.exitCode !== undefined) {
      recordExitCode(options.exitCode);
    }
    if (state === "completed") {
      maybeTriggerExit();
      return Promise.resolve();
    }

    const isLockLost = options.lockLost === true;
    if (isLockLost) {
      cursorPersistenceRevoked = true;
    }
    deps.markShuttingDown();

    // A1R6-1: On `writer.lock` loss, initiate `closeParentDb()` AND
    // `stopSearchIndexer()` SYNCHRONOUSLY on tick 0 BEFORE awaiting any
    // background watcher cleanup (even if a normal teardown attempt is already
    // awaiting `stopBackgroundWork`).
    let tick0DbClose: Promise<void> | null = null;
    let tick0IndexerStop: Promise<void> | null = null;
    if (isLockLost) {
      tick0DbClose = initiateParentDbCloseSync();
      tick0IndexerStop = initiateSearchIndexerStopSync();
    }

    if (activeAttempt !== null) {
      return activeAttempt;
    }
    state = "tearing_down";

    const attempt = (async () => {
      let bgPromise: Promise<void>;
      let dbClosePromise: Promise<void>;
      let indexerStopPromise: Promise<void>;

      if (isLockLost) {
        dbClosePromise = tick0DbClose ?? initiateParentDbCloseSync();
        indexerStopPromise = tick0IndexerStop ?? initiateSearchIndexerStopSync();
        // Start background watcher cleanup concurrently AFTER SQLite has
        // synchronously closed on tick 0, with `persistCursors: false`.
        bgPromise = initiateBackgroundWorkOnce(false);
      } else {
        bgPromise = initiateBackgroundWorkOnce(true);
        await bgPromise;
        // Close parent SQLite immediately alongside stopping the search indexer
        // so the parent stops writing without waiting for the child (`A1R3-4`).
        dbClosePromise = initiateParentDbCloseSync();
        indexerStopPromise = initiateSearchIndexerStopSync();
      }

      let indexerStopError: unknown = null;
      try {
        await indexerStopPromise;
      } catch (err) {
        indexerStopError = err;
        deps.onError?.("stopSearchIndexer", err);
      }
      let dbCloseError: unknown = null;
      try {
        await dbClosePromise;
      } catch (err) {
        dbCloseError = err;
        deps.onError?.("closeParentDb", err);
      }
      await bgPromise;

      // A1R8-1: Block discovery cleanup and `writer.lock` release if native
      // SQLite close failed (e.g. a live statement iterator keeps the handle
      // writable). Stay in `awaiting_db_close` and retry via keepalive until
      // `closeParentDb()` succeeds!
      if (dbCloseError !== null) {
        state = "awaiting_db_close";
        ensureKeepAlive();
        if (indexerStopError !== null) {
          armIndexerExitRecovery();
        }
        throw dbCloseError;
      }

      if (indexerStopError !== null) {
        state = "awaiting_indexer_exit";
        ensureKeepAlive();
        armIndexerExitRecovery();
        throw indexerStopError;
      }

      if (indexerExitUnsub) {
        const unsub = indexerExitUnsub;
        indexerExitUnsub = null;
        try {
          unsub();
        } catch {
          // ignore unsubscribe errors
        }
      }

      // A1R6-10: Propagate discovery cleanup errors (e.g. `EACCES` or lock
      // contention) instead of swallowing them and releasing `writer.lock`
      // silently. Stay in `awaiting_discovery_cleanup` until cleanup succeeds!
      try {
        await deps.closeDiscovery();
      } catch (err) {
        deps.onError?.("closeDiscovery", err);
        state = "awaiting_discovery_cleanup";
        ensureKeepAlive();
        throw err;
      }

      // A1R7-1: Retain keepalive and refuse to mark teardown complete or permit
      // exit if releasing/terminating the `writer.lock` helper fails (e.g. EPERM).
      try {
        await deps.releaseWriterLock();
      } catch (err) {
        deps.onError?.("releaseWriterLock", err);
        state = "awaiting_writer_lock_release";
        ensureKeepAlive();
        throw err;
      }

      clearHoldResources();
      deps.onComplete?.();
      state = "completed";
      resolveCompleted();
      maybeTriggerExit();
    })();

    const runPromise = attempt.finally(() => {
      if (activeAttempt === runPromise) {
        activeAttempt = null;
      }
    });
    activeAttempt = runPromise;
    return runPromise;
  };

  return {
    get state() {
      return state;
    },
    getState() {
      return state;
    },
    completed,
    beginShutdown() {
      deps.markShuttingDown();
    },
    setPendingExitCode(code: number) {
      recordExitCode(code);
      maybeTriggerExit();
    },
    run
  };
}

let activeMainTeardown: ServerTeardownCoordinator | null = null;
function getActiveMainTeardown(): ServerTeardownCoordinator | null {
  return activeMainTeardown;
}

export interface StartServerOptions {
  readonly packSource?: PackSource;
  /** Optional exit hook (primarily for deterministic teardown testing). */
  readonly requestExit?: (code: number) => void;
}

/** Start the HTTP/WebSocket host with the caller's node-pack source. */
export async function startServer(options: StartServerOptions = {}): Promise<FastifyInstance> {
/** The Node `process` as Electron extends it. `type` is absent elsewhere. */
reportElectronMainProcessType();

loadEnvironment(resolve(dirname(fileURLToPath(import.meta.url)), "../../.."));
process.env["NODETOOL_HOST"] ??= "source";
process.env["NODETOOL_SERVER_PROCESS"] = "1";
applyRuntimeEnv();
if (isSearchIndexerProcess()) {
  // A forked library indexer (D13): it serves no requests and loads no packs.
  configureLogging();
  return runSearchIndexerProcess();
}
const packSource = options.packSource ?? await loadBundledPackSource();
setDefaultPackSource(packSource);
const isProduction = process.env["NODETOOL_ENV"] === "production";

const log = createLogger("nodetool.websocket.server");
// Apply log level from NODETOOL_LOG_LEVEL / LOG_LEVEL env vars (the module
// initialises eagerly, but an explicit call here picks up any env mutations
// made by the process launcher before this point).
configureLogging();

// The Python interpreter scan runs while telemetry starts and the database
// opens and migrates. The node registry below is the first reader.
const pipMetadataRoots = detectPipMetadataRoots();

await ensureRunTraceTelemetry();
const startupT0 = performance.now();
// `performance.now()` counts from process start, so this is how long the
// process spent loading modules before startup work began. The startup marks
// below count from here.
log.info(`Modules loaded [${startupT0.toFixed(0)}ms after process start]`);
/**
 * When this process started. A generation or job row still in flight from
 * before this moment belongs to a process that is gone, and the startup sweeps
 * close it (docs/media-generation-tracking-design.md § 6.3).
 */
const PROCESS_STARTED_AT = new Date().toISOString();
const registeredStartupDisposers = new Set<() => void>();
type OpenedResourceChangeChannel = Awaited<
  ReturnType<typeof openResourceChangeChannelWithFallback>
>;
let searchIndexer: SearchIndexerSupervisor | null = null;
let searchIndexerStopPromise: Promise<void> | null = null;
let closeDbPromise: Promise<void> | null = null;
let pendingPostgresOpen: Promise<void> | null = null;
let pendingDaemonConnect: Promise<DaemonClient | null> | null = null;
let activeDaemonClient: DaemonClient | null = null;
let assetBackendHandle: ServerAssetBackendHandle | null = null;
let documentBackendHandle: ServerDocumentBackendHandle | null = null;
let pendingDaemonChangeFeedOpen: Promise<DaemonChangeFeedBridge | null> | null = null;
let daemonChangeFeedBridge: DaemonChangeFeedBridge | null = null;
let daemonModelFlushBridge: DaemonModelFlushBridge | null = null;
let usingDaemonDb = false;
let localTriggerOwnership: DaemonTriggerOwnership = {
  daemonOwnsLocalTriggers: false,
  triggerServiceOptions: {}
};
let pendingResourceChangeChannelOpen: Promise<OpenedResourceChangeChannel | null> | null = null;
let openedResourceChangeChannel: OpenedResourceChangeChannel | null = null;
let pendingWriterLockAcquire: Promise<WriterLockHandle | null> | null = null;
let resolvedSqliteDbPath: string | null = null;
let sqliteIsTransient = false;
let activeMigrationAbort: AbortController | null = null;
let activeMigrationConn: CloseableSqliteHandle | null = null;
const discovery = createServerDiscoveryController();
let writerLock: WriterLockHandle | null = null;
let lostWriterLockControl: WriterLockLossControl | null = null;
let writerLockLost = false;
let dbOpened = false;
let shuttingDown = false;
const isEsrchError = (err: unknown): boolean =>
  (err as NodeJS.ErrnoException | null)?.code === "ESRCH";
const isWriterLockHandleLost = (): boolean =>
  writerLock !== null &&
  (writerLock.isLost ||
    (typeof writerLock.isAliveSync === "function" && !writerLock.isAliveSync()));
const isTeardownActive = (): boolean =>
  shuttingDown ||
  writerLockLost ||
  isWriterLockHandleLost() ||
  teardown.getState() !== "idle";
const registerStartupStopHandle = (stop: () => void, label: string): (() => void) => {
  if (isTeardownActive()) {
    try {
      stop();
    } catch {
      // ignore disposal errors on late registration
    }
    throw new Error(`Server shutting down while registering ${label}`);
  }
  registeredStartupDisposers.add(stop);
  return stop;
};
const registerStartupTimer = <
  T extends ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>
>(
  timer: T,
  clearFn: (handle: T) => void,
  label: string
): T => {
  if (isTeardownActive()) {
    clearFn(timer);
    throw new Error(`Server shutting down while registering ${label}`);
  }
  registeredStartupDisposers.add(() => clearFn(timer));
  return timer;
};
const releaseWriterLock = async (): Promise<void> => {
  // A1R7-3: Await any in-flight startup writer-lock acquisition so a
  // late-arriving handle is captured and released before teardown completes.
  if (pendingWriterLockAcquire) {
    const lateHandle = await pendingWriterLockAcquire.catch(() => null);
    if (lateHandle && !writerLock) {
      writerLock = lateHandle;
    }
  }
  // A1R7-1: Retain `lostWriterLockControl` and `writerLock` until confirmed
  // helper exit or `ESRCH`; propagate non-`ESRCH` errors (e.g. `EPERM`) so the
  // coordinator retries under its keepalive instead of marking complete early.
  const control = lostWriterLockControl;
  const lock = writerLock;
  if (control) {
    try {
      await control.terminateLostHelper();
    } catch (err) {
      if (!isEsrchError(err)) {
        throw err;
      }
    }
    if (lostWriterLockControl === control) {
      lostWriterLockControl = null;
    }
    if (writerLock === lock) {
      writerLock = null;
    }
    return;
  }
  if (lock) {
    try {
      await lock.release();
    } catch (err) {
      if (!isEsrchError(err)) {
        throw err;
      }
    }
    if (writerLock === lock) {
      writerLock = null;
    }
  }
};
const assertWriterLockHealthy = (stage: string): void => {
  if (isWriterLockHandleLost() || writerLockLost) {
    throw new Error(`Writer lock lost ${stage}`);
  }
  if (shuttingDown || teardown.getState() !== "idle") {
    throw new Error(`Server shutting down ${stage}`);
  }
};
const assertWriterLockHealthyAsync = async (stage: string): Promise<void> => {
  assertWriterLockHealthy(stage);
  if (writerLock !== null && typeof writerLock.verifyAlive === "function") {
    const alive = await writerLock.verifyAlive();
    if (!alive) {
      writerLockLost = true;
      throw new Error(`Writer lock lost ${stage}`);
    }
  }
  assertWriterLockHealthy(stage);
};
const abortActiveMigration = (reason: string): void => {
  const controller = activeMigrationAbort;
  activeMigrationAbort = null;
  if (controller && !controller.signal.aborted) {
    controller.abort(new Error(`Writer lock lost during startup migration: ${reason}`));
  }
  const conn = activeMigrationConn;
  activeMigrationConn = null;
  if (conn && conn.isOpen) {
    try {
      conn.close();
    } catch {
      // ignore if already closed
    }
  }
};
const closeDaemonBridgesIfAny = async (): Promise<void> => {
  const flushBridge = daemonModelFlushBridge;
  daemonModelFlushBridge = null;
  if (flushBridge) {
    flushBridge.stop();
  }
  if (pendingDaemonChangeFeedOpen) {
    const pending = pendingDaemonChangeFeedOpen;
    const lateBridge = await pending.catch(() => null);
    if (lateBridge) {
      if (daemonChangeFeedBridge === lateBridge) {
        daemonChangeFeedBridge = null;
      }
      await lateBridge.stop().catch(() => undefined);
    }
  }
  const activeBridge = daemonChangeFeedBridge;
  daemonChangeFeedBridge = null;
  if (activeBridge) {
    await activeBridge.stop().catch(() => undefined);
  }
};
const closeResourceChangeChannelIfAny = async (): Promise<void> => {
  // A1R8-12: Await any in-flight PostgreSQL ResourceChangeChannel open and run
  // full `channel.close()` (clearing its 1-minute outbox timer and draining
  // LISTEN/outbox work) BEFORE closing the main PostgreSQL pool.
  if (pendingResourceChangeChannelOpen) {
    const pending = pendingResourceChangeChannelOpen;
    const lateChannel = await pending.catch(() => null);
    if (lateChannel) {
      if (openedResourceChangeChannel === lateChannel) {
        openedResourceChangeChannel = null;
      }
      await lateChannel.close().catch(() => undefined);
    }
  }
  await resourceChangeBus.close().catch(() => undefined);
  const activeChannel = openedResourceChangeChannel;
  openedResourceChangeChannel = null;
  if (activeChannel) {
    await activeChannel.close().catch(() => undefined);
  }
};
const closeParentDb = (): Promise<void> => {
  if (closeDbPromise) return closeDbPromise;
  // A1R7-3, A1R8-1, A1R8-12: Await any in-flight PostgreSQL connection or
  // ResourceChangeChannel open, close the channel cleanly BEFORE closing the
  // main DB pool, and keep `dbOpened = true` while propagating any SQLite
  // `closeDb()` error so teardown retries before releasing `writer.lock`.
  if (
    !dbOpened &&
    !pendingPostgresOpen &&
    !pendingDaemonConnect &&
    !activeDaemonClient &&
    !assetBackendHandle &&
    !documentBackendHandle &&
    !pendingDaemonChangeFeedOpen &&
    !daemonChangeFeedBridge &&
    !daemonModelFlushBridge &&
    !pendingResourceChangeChannelOpen &&
    !openedResourceChangeChannel
  ) {
    return Promise.resolve();
  }
  // Synchronous tick-0 close path for SQLite (no PG open, daemon client, or
  // resource-change channel) so unexpected `writer.lock` loss closes SQLite
  // immediately without yielding a microtask first (`A1R6-1`, `A1R8-1`).
  if (
    !pendingPostgresOpen &&
    !pendingDaemonConnect &&
    !activeDaemonClient &&
    !assetBackendHandle &&
    !documentBackendHandle &&
    !pendingDaemonChangeFeedOpen &&
    !daemonChangeFeedBridge &&
    !daemonModelFlushBridge &&
    !pendingResourceChangeChannelOpen &&
    !openedResourceChangeChannel
  ) {
    let rawClose: Promise<void>;
    clearAssetBackendResolver();
    clearServerDocumentBackendResolver();
    try {
      rawClose = closeDb();
    } catch (err) {
      rawClose = Promise.reject(err);
    }
    const closing = rawClose
      .then(() => {
        dbOpened = false;
      })
      .finally(() => {
        if (closeDbPromise === closing) {
          closeDbPromise = null;
        }
      });
    closeDbPromise = closing;
    return closing;
  }
  const closing = (async () => {
    if (pendingPostgresOpen) {
      await pendingPostgresOpen.catch(() => undefined);
    }
    if (pendingDaemonConnect) {
      await pendingDaemonConnect.catch(() => undefined);
    }
    const assets = assetBackendHandle;
    assetBackendHandle = null;
    clearAssetBackendResolver();
    const documents = documentBackendHandle;
    documentBackendHandle = null;
    clearServerDocumentBackendResolver();
    setExternalAssetsSingleUserLocal(null);
    setLocalSqliteLockLocality(null);
    await assets?.close().catch(() => undefined);
    await flushPendingDocumentMaterializations().catch(() => undefined);
    await documents?.close().catch(() => undefined);
    await closeDaemonBridgesIfAny();
    await closeResourceChangeChannelIfAny();
    if (dbOpened) {
      await closeDb();
      dbOpened = false;
      activeDaemonClient = null;
      usingDaemonDb = false;
      localTriggerOwnership = resolveDaemonTriggerOwnership(null);
      setActiveDaemonStoreClient(null);
      setDefaultVectorDaemonClient(null);
      resetDefaultStore();
      setGamePlaySigningKey(null);
      return;
    }
    const danglingClient = activeDaemonClient;
    activeDaemonClient = null;
    usingDaemonDb = false;
    localTriggerOwnership = resolveDaemonTriggerOwnership(null);
    setActiveDaemonStoreClient(null);
    setDefaultVectorDaemonClient(null);
    resetDefaultStore();
    setGamePlaySigningKey(null);
    if (danglingClient) {
      await danglingClient.close().catch(() => undefined);
    }
  })().finally(() => {
    if (closeDbPromise === closing) {
      closeDbPromise = null;
    }
  });
  closeDbPromise = closing;
  return closing;
};
const cancelSearchIndexerRestart = (): void => {
  searchIndexer?.cancelPendingRestart?.();
};
const canStartSearchIndexer = (): boolean =>
  !shuttingDown &&
  !writerLockLost &&
  !(
    writerLock !== null &&
    (writerLock.isLost ||
      (typeof writerLock.isAliveSync === "function" && !writerLock.isAliveSync()))
  );
const stopSearchIndexer = (): Promise<void> => {
  if (searchIndexerStopPromise) {
    return searchIndexerStopPromise;
  }
  const indexer = searchIndexer;
  if (!indexer) {
    return Promise.resolve();
  }
  indexer.cancelPendingRestart?.();
  // Invoke `indexer.stop()` synchronously (no leading microtask defer) and
  // cache the returned promise so normal shutdown and lock loss converge on
  // the immediate stop while keeping `searchIndexer` intact until termination
  // succeeds (`A1R4-5`, `A1R7-4`).
  let rawStop: Promise<void>;
  try {
    rawStop = Promise.resolve(indexer.stop());
  } catch (err) {
    rawStop = Promise.reject(err);
  }
  const stopping = rawStop.then(
    () => {
      if (searchIndexer === indexer) {
        searchIndexer = null;
      }
      if (searchIndexerStopPromise === stopping) {
        searchIndexerStopPromise = null;
      }
    },
    (err) => {
      if (searchIndexerStopPromise === stopping) {
        searchIndexerStopPromise = null;
      }
      throw err;
    }
  );
  searchIndexerStopPromise = stopping;
  return stopping;
};
let redirectServerHandle: ReturnType<typeof createHttpServer> | null = null;
const closeRedirectServer = async (): Promise<void> => {
  const server = redirectServerHandle;
  redirectServerHandle = null;
  if (!server) return;
  await new Promise<void>((resolveClose) => {
    try {
      server.close(() => resolveClose());
      server.closeAllConnections?.();
    } catch {
      resolveClose();
    }
  });
};
const registerRedirectServer = (server: ReturnType<typeof createHttpServer>): void => {
  if (isTeardownActive()) {
    try {
      server.close();
      server.closeAllConnections?.();
    } catch {
      // ignore close errors during late registration
    }
    throw new Error("Server shutting down while registering HTTP redirect server");
  }
  redirectServerHandle = server;
};
let triggerServicesHandle: {
  stop(options?: { readonly persistCursors?: boolean | (() => boolean) }): Promise<void>;
} | null = null;
const registerTriggerServices = async (services: {
  stop(options?: { readonly persistCursors?: boolean | (() => boolean) }): Promise<void>;
}): Promise<void> => {
  if (isTeardownActive()) {
    await services.stop({ persistCursors: false }).catch(() => undefined);
    throw new Error("Server shutting down while registering trigger services");
  }
  triggerServicesHandle = services;
};
let localBridgeRef: { close(): void } | null = null;
let workerBridgeRef: { close(): void } | null = null;
let appRef: FastifyInstance | null = null;
let removeSignalHandlers: (() => void) | null = null;
const removeInstanceOnExit = () => discovery.removeSync();

const stopBackgroundWorkOnce = async (
  bgOptions?: StopBackgroundWorkOptions
): Promise<void> => {
  for (const dispose of [...registeredStartupDisposers]) {
    registeredStartupDisposers.delete(dispose);
    try {
      dispose();
    } catch {
      // ignore individual disposer errors during shutdown
    }
  }
  await closeRedirectServer();
  abortActiveMigration("server close");
  stopResourceChangeFeeds();
  daemonModelFlushBridge?.stop();
  const triggers = triggerServicesHandle;
  triggerServicesHandle = null;
  if (triggers) {
    // Pass live persistence getter so both immediate lock loss and mid-teardown
    // lock loss skip catch-up scans and DB cursor writes (`A1R6-1`, `A1R7-5`).
    const canPersistTriggerCursors = (): boolean => {
      if (bgOptions && !bgOptions.shouldPersistCursors()) {
        return false;
      }
      if (!dbOpened || writerLockLost) {
        return false;
      }
      if (
        writerLock !== null &&
        (writerLock.isLost ||
          (typeof writerLock.isAliveSync === "function" && !writerLock.isAliveSync()))
      ) {
        return false;
      }
      return true;
    };
    await triggers.stop({ persistCursors: canPersistTriggerCursors }).catch(() => undefined);
  }
  localBridgeRef?.close();
  workerBridgeRef?.close();
};

const teardown = createServerTeardownCoordinator({
  markShuttingDown: () => {
    shuttingDown = true;
    discovery.beginShutdown();
    cancelSearchIndexerRestart();
  },
  stopBackgroundWork: stopBackgroundWorkOnce,
  closeParentDb,
  stopSearchIndexer,
  isSearchIndexerRunning: () =>
    searchIndexer !== null &&
    (searchIndexer.isRunning ? searchIndexer.isRunning() : true),
  onSearchIndexerExit: (listener) => searchIndexer?.onChildExit?.(listener) ?? (() => undefined),
  closeDiscovery: () => discovery.close(),
  releaseWriterLock,
  onComplete: () => {
    process.off("exit", removeInstanceOnExit);
    removeSignalHandlers?.();
    removeSignalHandlers = null;
    if (activeMainTeardown === teardown) {
      activeMainTeardown = null;
    }
  },
  requestExit:
    options.requestExit ??
    ((code: number) => {
      if (!process.env["VITEST"]) {
        process.exit(code);
      }
    }),
  onError: (stage, err) => {
    if (stage === "stopSearchIndexer") {
      log.error(
        "Search indexer failed to terminate during teardown — keeping discovery and writer.lock held until child exits",
        err instanceof Error ? err : new Error(String(err))
      );
    } else {
      log.warn(`Teardown stage "${stage}" reported an error`, {
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }
});
activeMainTeardown = teardown;

/**
 * How long SIGTERM waits for aborted turns and runs to settle. Under Fly's
 * 300 s cap between the signal and the kill; the drain the deploy script runs
 * first is what actually waits for a long turn, so this is the fallback for a
 * restart nobody drained.
 */
function shutdownGraceMs(): number {
  const raw = process.env["NODETOOL_SHUTDOWN_GRACE_MS"];
  if (!raw) return 240_000;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 240_000;
}

let shutdownInProgress = false;

async function shutdown(signal: string): Promise<void> {
  const currentState = teardown.getState();
  if (isAwaitingTeardownRecovery(currentState)) {
    log.info(
      `${signal} received again while awaiting teardown recovery (${currentState}) — retrying teardown`
    );
    try {
      await teardown.run({ exitCode: 1 });
    } catch {
      // Still blocked (e.g. EPERM / EACCES): stay alive holding discovery and
      // writer.lock until recovery completes (`A1R5-5`, `A1R6-10`, `A1R7-1`).
    }
    return;
  }
  // The wait below can last minutes; a second signal in that window must not
  // run the teardown a second time on top of the first.
  if (shutdownInProgress) {
    log.info(`${signal} received again — shutdown already in progress`);
    return;
  }
  shutdownInProgress = true;
  teardown.beginShutdown();
  abortActiveMigration(`${signal} received`);
  log.info(`${signal} received — shutting down`);
  // Take no new work first, so nothing starts during the wait below.
  startDrain();
  const abortedTurns = chatTurnRegistry.abortAll("shutdown");
  const cancelledJobs = jobRunRegistry.cancelAll();
  if (abortedTurns > 0 || cancelledJobs > 0) {
    log.info("Aborting in-flight work", {
      turns: abortedTurns,
      jobs: cancelledJobs
    });
  }
  const grace = shutdownGraceMs();
  const [turnsDrained, jobsDrained] = await Promise.all([
    chatTurnRegistry.drained(grace),
    jobRunRegistry.drained(grace)
  ]);
  if (!turnsDrained || !jobsDrained) {
    // The turn's own `finally` writes the stand-in tool-result rows, so a
    // turn still running here is one whose transcript stays incomplete.
    log.warn("Shutdown grace expired with work still running", {
      graceMs: grace,
      turns: chatTurnRegistry.runningCount(),
      jobs: jobRunRegistry.runningCount()
    });
  }
  stopResourceChangeFeeds();
  await resourceChangeBus.close();
  // Spans are batched, so without this every span the last turns produced dies
  // with the process.
  await shutdownTelemetry();
  log.info("Closing Python bridge");
  // Run single-writer teardown through `app.close()` (which invokes
  // `teardown.run()` in `onClose`). If stopping the search indexer fails (e.g.
  // `EPERM`) or discovery cleanup fails (`EACCES`), do NOT call `process.exit(1)`
  // early: stay alive holding discovery and `writer.lock` until teardown
  // completes (`A1R5-5`, `A1R6-10`).
  if (appRef) {
    try {
      await appRef.close();
    } catch {
      // `app.close()` may reject when `stopSearchIndexer()` fails with EPERM,
      // `closeDiscovery()` fails with EACCES, or Fastify was not yet listening.
    }
  }
  const stateAfterClose = teardown.getState();
  if (stateAfterClose === "completed") {
    teardown.setPendingExitCode(0);
    return;
  }
  if (isAwaitingTeardownRecovery(stateAfterClose)) {
    teardown.setPendingExitCode(1);
    return;
  }
  try {
    await teardown.run({ exitCode: 0 });
  } catch {
    teardown.setPendingExitCode(1);
  }
}

const onSigint = () => void shutdown("SIGINT");
const onSigterm = () => void shutdown("SIGTERM");
const onSigusr2 = () => {
  log.info("SIGUSR2 received — draining");
  startDrain();
};
const onSigbreak = () => void shutdown("SIGBREAK");
const installSignalHandlers = (): void => {
  if (removeSignalHandlers) return;
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  // The deploy's drain signal: stop taking work and let the turns in flight
  // finish, without a deadline. `scripts/fly-rolling-deploy.sh` sends it, waits
  // for /health to report no turns and no jobs, and only then replaces the
  // machine — which is what keeps a 30-minute turn off Fly's 300 s SIGTERM cap.
  process.on("SIGUSR2", onSigusr2);
  // On Windows, Ctrl+C in some terminals fires SIGBREAK instead of SIGINT
  if (process.platform === "win32") {
    process.on("SIGBREAK", onSigbreak);
  }
  removeSignalHandlers = () => {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    process.off("SIGUSR2", onSigusr2);
    if (process.platform === "win32") {
      process.off("SIGBREAK", onSigbreak);
    }
  };
};

const handleUnexpectedWriterLockLoss = (
  reason: string,
  control?: WriterLockLossControl
): Promise<void> => {
  // Retain `writerLock` until teardown completes and set `writerLockLost`
  // synchronously so startup checks never mistake a lost lock for "no lock".
  writerLockLost = true;
  if (control) {
    lostWriterLockControl = control;
  }
  const alreadyShuttingDown = shuttingDown;
  teardown.beginShutdown();
  // Immediately abort any in-flight startup migration and close its SQLite
  // handle synchronously BEFORE dbOpened may even be true (A1R2-8).
  abortActiveMigration(reason);
  if (alreadyShuttingDown) {
    log.error(
      "SQLite writer.lock lost during shutdown — closing database immediately",
      { reason }
    );
  } else {
    log.error(
      "SQLite writer.lock lost unexpectedly — closing database and initiating emergency shutdown",
      { reason }
    );
    startDrain();
  }
  chatTurnRegistry.abortAll("shutdown");
  jobRunRegistry.cancelAll();
  return (async () => {
    try {
      await teardown.run({ lockLost: true });
    } catch (err) {
      // Indexer stop, discovery cleanup, or lock release failed (e.g. EPERM / EACCES): keep
      // pending exit code 1 armed ONLY for when recovery completes, and
      // propagate rejection so writer-lock.ts keeps any live helper holding
      // writer.lock (`A1R5-5`, `A1R6-10`, `A1R7-1`).
      if (!alreadyShuttingDown) {
        teardown.setPendingExitCode(1);
      }
      throw err;
    }
    if (!alreadyShuttingDown) {
      if (appRef) {
        try {
          await appRef.close();
        } catch {
          // ignore close errors during emergency shutdown
        }
      }
      teardown.setPendingExitCode(1);
    }
  })();
};
let dbReady = false;
let resolveDbReady!: () => void;
let rejectDbReady!: (err: unknown) => void;
const dbReadyPromise = new Promise<void>((res, rej) => {
  resolveDbReady = res;
  rejectDbReady = rej;
});
dbReadyPromise.catch(() => undefined);
function startupMs(): string {
  return `${(performance.now() - startupT0).toFixed(0)}ms`;
}

// ---------------------------------------------------------------------------
// Database setup (deferred until HTTP listener + server.instance.json are live
// so an offline native writer sees `/ready` and releases `writer.lock` first)
// ---------------------------------------------------------------------------

function maskDatabaseUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.password) {
      parsed.password = "***";
    }
    return parsed.toString();
  } catch {
    return "(provided)";
  }
}

async function initializeDatabaseAndServices(
  boundPort: number,
  loopbackBaseUrl: string
): Promise<void> {
  const postgresDatabaseUrl = getPostgresDatabaseUrl();
  const rawDbPath = postgresDatabaseUrl ? "" : getDefaultDbPath();
  const targetSpec = postgresDatabaseUrl ? null : classifySqliteTarget(rawDbPath);
  const configuredApiUsers =
    !postgresDatabaseUrl && apiUsers
      ? Object.values(await apiUsers.listUsers()).map((user) => user.id)
      : [];
  const singleUserLocal = isSingleUserLocalDeployment({
    postgresDatabaseUrl,
    supabaseMode,
    oidcMode,
    enforceAuth,
    apiUserIds: configuredApiUsers
  });
  setExternalAssetsSingleUserLocal(singleUserLocal);
  setLocalSqliteLockLocality(singleUserLocal);

  const backendDecision = selectServerDatabaseBackend({
    postgresDatabaseUrl,
    sqliteTransient: targetSpec?.transient ?? false,
    supabaseMode,
    oidcMode,
    enforceAuth,
    apiUserIds: configuredApiUsers,
    daemonEnv: process.env["NODETOOL_DAEMON"],
    hasDaemonBinary: () => hasDaemonBinaryOrThrow()
  });

  if (backendDecision.backend === "postgres" && postgresDatabaseUrl) {
    assertWriterLockHealthy("before opening PostgreSQL database");
    const pgOpen = initPostgresDb(postgresDatabaseUrl).then(() => {
      dbOpened = true;
    });
    pendingPostgresOpen = pgOpen;
    try {
      await pgOpen;
    } finally {
      if (pendingPostgresOpen === pgOpen) {
        pendingPostgresOpen = null;
      }
    }
    assertWriterLockHealthy("after opening PostgreSQL database");
    installServerAssetBackendResolver({
      usingDaemonDb: () => false,
      daemonBackend: null
    });
    installServerDocumentBackendResolver({
      usingDaemonDb: () => false,
      daemonBackend: null,
      daemonDisabled: () => process.env["NODETOOL_DAEMON"] === "0",
      enforceAuth: () => enforceAuth,
      isMultiTenant: () => !singleUserLocal,
      authProvider: () =>
        supabaseMode ? "supabase" : oidcMode ? "oidc" : undefined
    });
    if (getInstanceId()) {
      assertWriterLockHealthy("before opening resource change channel");
      const rawChannelOpen = openResourceChangeChannelWithFallback(
        postgresDatabaseUrl,
        process.env["DIRECT_URL"],
        (message) => resourceChangeBus.receive(message),
        () => resourceChangeBus.resync()
      );
      const trackedChannelOpen = rawChannelOpen.then(
        (ch) => {
          openedResourceChangeChannel = ch;
          return ch;
        },
        () => null
      );
      pendingResourceChangeChannelOpen = trackedChannelOpen;
      let channel: OpenedResourceChangeChannel;
      try {
        channel = await rawChannelOpen;
      } finally {
        if (pendingResourceChangeChannelOpen === trackedChannelOpen) {
          pendingResourceChangeChannelOpen = null;
        }
      }
      if (isTeardownActive()) {
        // A1R8-12: Call full `channel.close()` (not just `stopListening()`) so
        // the 1-minute outbox sweep timer is cleared on late shutdown.
        if (openedResourceChangeChannel === channel) {
          openedResourceChangeChannel = null;
        }
        await channel.close().catch(() => undefined);
        throw new Error("Server shutting down after opening resource change channel");
      }
      resourceChangeBus.setTransport(channel);
      onDrain(() => {
        void channel.stopListening().catch((error: unknown) => {
          log.error("Resource change listener shutdown failed", {
            error: String(error)
          });
        });
      });
    }
    if (shuttingDown) {
      throw new Error("Server shutting down before publishing server.instance.json");
    }
    await discovery.publish(
      {
        enforceAuth,
        dbPath: null,
        baseUrl: loopbackBaseUrl,
        port: boundPort,
        instanceId: getInstanceId() ?? crypto.randomUUID()
      },
      () => !shuttingDown
    );
    log.info(`PostgreSQL database ready [${startupMs()}]`, {
      url: maskDatabaseUrl(postgresDatabaseUrl)
    });
  } else if (backendDecision.backend === "daemon" && targetSpec && !targetSpec.transient) {
    assertWriterLockHealthy("before resolving daemon SQLite path");
    const canonicalLocation = await resolveCanonicalDbLocation(targetSpec.rawDiskPath);
    assertWriterLockHealthy("before connecting to nodetool-daemon");
    const effectiveDbPath = canonicalLocation.dbPath;
    const instanceId = getInstanceId() ?? crypto.randomUUID();
    sqliteIsTransient = false;
    resolvedSqliteDbPath = effectiveDbPath;

    const expectedVectorDbPath = getDefaultVectorstoreDbPath();
    log.info(`Connecting to nodetool-daemon for SQLite database at: ${effectiveDbPath}`, {
      reason: backendDecision.reason,
      expectedVectorDbPath
    });
    // Connect the capability-gated document backend FIRST with `start: true`
    // (requiring `documents.live.v1`) so an older running daemon gets the §6.5
    // `retire` upgrade handoff before any other client holds a socket open,
    // falling back cleanly to `WorkspaceDocumentBackend` only when no upgraded
    // binary exists.
    const connectedDocuments = await connectServerDocumentBackend({
      database: effectiveDbPath,
      start: true,
      daemonArgs: ["--vector-db", expectedVectorDbPath]
    });
    if (connectedDocuments.mode === "workspace_fallback") {
      await connectedDocuments.close().catch(() => undefined);
      throw new Error(
        "nodetool-daemon lacks required documents.live.v1 capability after upgrade check; cannot run WorkspaceDocumentBackend over daemon SQL. Upgrade nodetool-daemon or set NODETOOL_DAEMON=0."
      );
    }
    if (isTeardownActive()) {
      await connectedDocuments.close().catch(() => undefined);
      throw new Error("Server shutting down after connecting document backend");
    }
    documentBackendHandle = connectedDocuments;

    // Connect the capability-gated asset backend with `start: true` so an older
    // running daemon lacking `assets.unified.v1` gets the §6.5 `retire` upgrade
    // handoff when a newer binary is installed, falling back cleanly to
    // `WorkspaceAssetBackend` only when no upgraded binary exists (`TS-21`).
    let connectedAssets: ServerAssetBackendHandle;
    try {
      connectedAssets = await connectServerAssetBackend({
        database: effectiveDbPath,
        start: true,
        daemonArgs: ["--vector-db", expectedVectorDbPath]
      });
    } catch (error) {
      if (documentBackendHandle === connectedDocuments) {
        documentBackendHandle = null;
      }
      await connectedDocuments.close().catch(() => undefined);
      throw error;
    }
    if (isTeardownActive()) {
      if (documentBackendHandle === connectedDocuments) {
        documentBackendHandle = null;
      }
      await connectedAssets.close().catch(() => undefined);
      await connectedDocuments.close().catch(() => undefined);
      throw new Error("Server shutting down after connecting asset backend");
    }
    assetBackendHandle = connectedAssets;

    const rawConnect = DaemonClient.connect({
      database: effectiveDbPath,
      identity: { kind: "trusted", name: "nodetool-server" },
      want: [
        DaemonCapability.sql,
        DaemonCapability.rowsRead,
        DaemonCapability.secrets,
        DaemonCapability.changes
      ],
      daemonArgs: ["--vector-db", expectedVectorDbPath]
    });
    const trackedConnect = rawConnect.then(
      (client) => {
        activeDaemonClient = client;
        return client;
      },
      () => null
    );
    pendingDaemonConnect = trackedConnect;
    let client: DaemonClient;
    try {
      client = await rawConnect;
    } catch (error) {
      if (assetBackendHandle === connectedAssets) {
        assetBackendHandle = null;
      }
      if (documentBackendHandle === connectedDocuments) {
        documentBackendHandle = null;
      }
      await connectedAssets.close().catch(() => undefined);
      await connectedDocuments.close().catch(() => undefined);
      throw error;
    } finally {
      if (pendingDaemonConnect === trackedConnect) {
        pendingDaemonConnect = null;
      }
    }
    if (isTeardownActive()) {
      if (activeDaemonClient === client) {
        activeDaemonClient = null;
      }
      if (assetBackendHandle === connectedAssets) {
        assetBackendHandle = null;
      }
      if (documentBackendHandle === connectedDocuments) {
        documentBackendHandle = null;
      }
      await connectedAssets.close().catch(() => undefined);
      await connectedDocuments.close().catch(() => undefined);
      await client.close().catch(() => undefined);
      throw new Error("Server shutting down after connecting to nodetool-daemon");
    }
    activeDaemonClient = client;
    initDaemonDb(client, { ownsClient: true });
    dbOpened = true;
    usingDaemonDb = true;
    installServerAssetBackendResolver({
      usingDaemonDb: () => usingDaemonDb,
      daemonBackend: connectedAssets.daemonBackend,
      workspaceBackend: connectedAssets.workspaceBackend
    });
    installServerDocumentBackendResolver({
      usingDaemonDb: () => usingDaemonDb,
      daemonBackend: connectedDocuments.daemonBackend,
      workspaceBackend: connectedDocuments.workspaceBackend,
      daemonDisabled: () => process.env["NODETOOL_DAEMON"] === "0",
      enforceAuth: () => enforceAuth,
      isMultiTenant: () => !singleUserLocal,
      authProvider: () =>
        supabaseMode ? "supabase" : oidcMode ? "oidc" : undefined
    });
    localTriggerOwnership = resolveDaemonTriggerOwnership(client);
    setActiveDaemonStoreClient(client);
    const vectorDecision = shouldUseDaemonVectorStore(client, expectedVectorDbPath);
    if (vectorDecision.useDaemon) {
      setDefaultVectorDaemonClient(client, {
        validateDaemon: (activeClient) =>
          shouldUseDaemonVectorStore(
            activeClient as typeof client,
            expectedVectorDbPath
          ).useDaemon
      });
    } else if (vectorDecision.reason === "path_mismatch") {
      log.warn(
        "Skipping daemon vectorstore delegation because daemon vector database does not match expected VECTORSTORE_DB_PATH",
        {
          daemonVectorDb: vectorDecision.daemonVectorDb,
          expectedVectorDb: vectorDecision.expectedVectorDb
        }
      );
    }

    await discovery.publish(
      {
        enforceAuth,
        dbPath: effectiveDbPath,
        baseUrl: loopbackBaseUrl,
        port: boundPort,
        instanceId
      },
      () => !shuttingDown
    );
    assertWriterLockHealthy("while publishing server.instance.json");
    log.info(`Daemon-backed SQLite database ready [${startupMs()}]`, {
      path: effectiveDbPath,
      daemonPid: client.welcome.daemon.pid
    });
  } else {
    assertWriterLockHealthy("before resolving SQLite path");
    const sqliteTarget = targetSpec!;
    const canonicalLocation = sqliteTarget.transient
      ? null
      : await resolveCanonicalDbLocation(sqliteTarget.rawDiskPath);
    assertWriterLockHealthy("before acquiring writer.lock");
    const effectiveDbPath = sqliteTarget.transient
      ? sqliteTarget.sqlitePath
      : canonicalLocation!.dbPath;
    const instanceId = getInstanceId() ?? crypto.randomUUID();

    // 1. Acquire `<dbDir>/writer.lock` immediately (non-blocking) BEFORE
    // touching SQLite or publishing `server.instance.json`. Register the
    // pending promise BEFORE awaiting so startup teardown awaits & releases
    // any late-arriving handle (`A1R7-3`).
    let acquiredWriterLock: WriterLockHandle | null = null;
    if (canonicalLocation) {
      assertWriterLockHealthy("before acquiring writer.lock");
      const rawLockAttempt = tryAcquireWriterLockDetailed(canonicalLocation.dbDir, {
        instanceId,
        appName: "nodetool-server",
        onLost: handleUnexpectedWriterLockLoss
      });
      const trackedAcquire = rawLockAttempt.then(
        (attempt) => {
          if (attempt.status === "locked") {
            writerLock ??= attempt.handle;
            return attempt.handle;
          }
          return null;
        },
        () => null
      );
      pendingWriterLockAcquire = trackedAcquire;
      let lockAttempt: Awaited<typeof rawLockAttempt>;
      try {
        lockAttempt = await rawLockAttempt;
      } finally {
        if (pendingWriterLockAcquire === trackedAcquire) {
          pendingWriterLockAcquire = null;
        }
      }
      if (lockAttempt.status === "busy") {
        const busy = new WriterLockBusyError(lockAttempt.lockPath, lockAttempt.holder);
        // The desktop app reads this line to name the holder.
        process.stderr.write(`${formatWriterLockBusySignal(busy)}\n`);
        throw busy;
      }
      assertWriterLockHealthy("after acquiring writer.lock");
      acquiredWriterLock = lockAttempt.handle;
      writerLock = acquiredWriterLock;
    }

    // 2. Run SQLite migrations and open the database under the held lock.
    log.info(`Initializing SQLite database at: ${effectiveDbPath}`);
    if (sqliteTarget.transient) {
      sqliteIsTransient = true;
      resolvedSqliteDbPath = null;
      // For transient (`:memory:` or `""`) SQLite targets, open the retained
      // connection FIRST and migrate directly on it so post-baseline migrations
      // are preserved on the live in-memory database (A1R2-11).
      initDb(effectiveDbPath);
      dbOpened = true;
      const runner = new MigrationRunner(new SQLiteMigrationAdapter(getRawDb()));
      const appliedMigrations = await runner.migrate();
      if (appliedMigrations.length > 0) {
        log.info(`SQLite migrations applied [${startupMs()}]`, {
          count: appliedMigrations.length,
          versions: appliedMigrations
        });
      }
    } else {
      sqliteIsTransient = false;
      resolvedSqliteDbPath = canonicalLocation!.dbPath;
      mkdirSync(dirname(effectiveDbPath), { recursive: true });
      await assertWriterLockHealthyAsync("before migrating database");
      assertWriterLockHealthy("before migrating database");
      const migrationAbort = new AbortController();
      activeMigrationAbort = migrationAbort;
      let appliedMigrations: string[];
      try {
        appliedMigrations = await runStartupSqliteMigration(effectiveDbPath, {
          signal: migrationAbort.signal,
          lockHandle: acquiredWriterLock,
          assertLockAlive: () => {
            if (writerLockLost || (acquiredWriterLock !== null && acquiredWriterLock.isLost)) {
              throw new Error("Writer lock lost during startup migration");
            }
            if (shuttingDown) {
              throw new Error("Server shutting down during startup migration");
            }
          },
          onOpenConnection: (conn) => {
            activeMigrationConn = conn;
          }
        });
      } finally {
        if (activeMigrationAbort === migrationAbort) {
          activeMigrationAbort = null;
        }
        activeMigrationConn = null;
      }
      if (appliedMigrations.length > 0) {
        log.info(`SQLite migrations applied [${startupMs()}]`, {
          count: appliedMigrations.length,
          versions: appliedMigrations
        });
      }
      await assertWriterLockHealthyAsync("before opening database");
      // Synchronous ownership check IMMEDIATELY before retained `initDb` with
      // zero awaits in between (`A1R5-1`).
      assertWriterLockHealthy("before opening database");
      initDb(effectiveDbPath);
      dbOpened = true;
      await assertWriterLockHealthyAsync("while opening database");
    }

    // 3. Publish `server.instance.json` once SQLite is open under the lock.
    await discovery.publish(
      {
        enforceAuth,
        dbPath: canonicalLocation?.dbPath ?? null,
        baseUrl: loopbackBaseUrl,
        port: boundPort,
        instanceId
      },
      () =>
        !shuttingDown &&
        !writerLockLost &&
        !(
          acquiredWriterLock !== null &&
          (acquiredWriterLock.isLost ||
            (typeof acquiredWriterLock.isAliveSync === "function" &&
              !acquiredWriterLock.isAliveSync()))
        )
    );
    await assertWriterLockHealthyAsync("while publishing server.instance.json");
    installServerAssetBackendResolver({
      usingDaemonDb: () => false,
      daemonBackend: null
    });
    installServerDocumentBackendResolver({
      usingDaemonDb: () => false,
      daemonBackend: null,
      daemonDisabled: () => process.env["NODETOOL_DAEMON"] === "0",
      enforceAuth: () => enforceAuth,
      isMultiTenant: () => !singleUserLocal,
      authProvider: () =>
        supabaseMode ? "supabase" : oidcMode ? "oidc" : undefined
    });
    log.info(`SQLite database ready [${startupMs()}]`, { path: effectiveDbPath });
  }

  // A1R8-13: Check shutdown and writer-lock ownership synchronously immediately
  // before reinstalling resource-change observers and library index hooks.
  assertWriterLockHealthy("before starting resource change feeds");
  startResourceChangeFeeds();
  if (!assetBackendHandle) {
    installServerAssetBackendResolver({
      usingDaemonDb: () => usingDaemonDb,
      daemonBackend: null,
      workspaceBackend: createServerWorkspaceAssetBackend()
    });
  }
  if (!documentBackendHandle) {
    installServerDocumentBackendResolver({
      usingDaemonDb: () => usingDaemonDb,
      daemonBackend: null,
      workspaceBackend: createServerWorkspaceDocumentBackend(),
      daemonDisabled: () => process.env["NODETOOL_DAEMON"] === "0",
      enforceAuth: () => enforceAuth,
      isMultiTenant: () => !singleUserLocal,
      authProvider: () =>
        supabaseMode ? "supabase" : oidcMode ? "oidc" : undefined
    });
  }

  if (activeDaemonClient) {
    daemonModelFlushBridge = startDaemonModelFlushBridge(activeDaemonClient);
    const rawFeedBridge = startDaemonChangeFeedBridge(activeDaemonClient, {
      bus: resourceChangeBus
    });
    const trackedFeedBridge = rawFeedBridge.then(
      (bridge) => {
        daemonChangeFeedBridge = bridge;
        return bridge;
      },
      () => null
    );
    pendingDaemonChangeFeedOpen = trackedFeedBridge;
    let bridge: DaemonChangeFeedBridge;
    try {
      bridge = await rawFeedBridge;
    } finally {
      if (pendingDaemonChangeFeedOpen === trackedFeedBridge) {
        pendingDaemonChangeFeedOpen = null;
      }
    }
    if (isTeardownActive()) {
      if (daemonChangeFeedBridge === bridge) {
        daemonChangeFeedBridge = null;
      }
      await bridge.stop().catch(() => undefined);
      throw new Error("Server shutting down after subscribing to daemon change feed");
    }
  }
  // Library search (docs/plans/library-search.md, D4): index assets and
  // documents as they are written. The reconcile below repairs what a raw
  // update or a stopped server missed, so searches never reconcile.
  startLibraryIndexWrites();
  setLibraryIndexMaintained(true);

  // Initialize master key from keychain before any secret access. On daemon
  // mode, `nodetool-daemon` owns the OS keychain and secret store (`secrets.*`),
  // so the server skips `initMasterKey()` (`keytar`).
  if (!usingDaemonDb) {
    // Callers that need provider credentials bind their own `(key) =>
    // getSecret(key, userId)` closure when invoking provider APIs — there is no
    // shared global resolver.
    //
    // A machine with no keychain (a container, CI, a server without a D-Bus
    // session) cannot unlock the store. The server still starts, the way the
    // CLI commands do: provider keys from the environment keep working, and
    // only reading or writing a stored secret fails. Exiting here made
    // `npx @nodetool-ai/cli serve` unusable on every headless machine.
    try {
      await initMasterKey();
    } catch (err) {
      log.warn(
        "Secret store is locked: stored secrets are unavailable, and provider " +
          "keys are read from the environment. Set SECRETS_MASTER_KEY to a " +
          "base64-encoded 32-byte key to enable the store.",
        { error: err instanceof Error ? err.message : String(err) }
      );
    }
  } else if (activeDaemonClient) {
    try {
      await initGamePlaySigningKeyForDaemon(activeDaemonClient);
    } catch (err) {
      log.warn("Could not initialize daemon game-play signing key", {
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }

  // Transformers.js fixes its cache directory on first import, which happens
  // after this point, so a directory saved in Settings must be applied now.
  try {
    const tjsCacheDir = await applyTransformersJsCacheSetting(LOCAL_USER_ID);
    if (tjsCacheDir) {
      log.info("Transformers.js cache directory from Settings", { path: tjsCacheDir });
    }
  } catch (err) {
    log.warn("Could not read TRANSFORMERS_JS_CACHE_DIR from Settings", {
      error: err instanceof Error ? err.message : String(err)
    });
  }

  // A Hugging Face mirror saved in Settings reaches the in-process Hub calls
  // that read the environment, such as Transformers.js models a workflow
  // fetches on first run. The cloud keeps the operator's environment.
  if (!isCloudProfile()) {
    try {
      const hfEndpoint = await applyHfEndpointSetting(LOCAL_USER_ID);
      if (hfEndpoint) {
        log.info("Hugging Face Hub host from Settings", { endpoint: hfEndpoint });
      }
    } catch (err) {
      log.warn("Could not read HF_ENDPOINT from Settings", {
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }

  // A1R7-13: Check shutdown/lock health synchronously after master-key and
  // settings awaits BEFORE starting any sweeps, maintenance workers, or timers.
  assertWriterLockHealthy("before starting maintenance workers");

  // Bookkeeping for media generations: close the rows a restart orphaned, and
  // keep refining estimates into billed amounts while the server runs.
  void sweepInterruptedGenerations(PROCESS_STARTED_AT).catch((err: unknown) => {
    log.warn("Interrupted-generation sweep failed", {
      error: err instanceof Error ? err.message : String(err)
    });
  });
  void sweepInterruptedJobs(PROCESS_STARTED_AT, {
    sharedDatabase: Boolean(postgresDatabaseUrl)
  }).catch((err: unknown) => {
    log.warn("Interrupted-job sweep failed", {
      error: err instanceof Error ? err.message : String(err)
    });
  });
  registerStartupStopHandle(
    startGenerationReconcileWorker({
      resolveSecret: (key, userId) => getSecret(key, userId)
    }),
    "generation reconcile worker"
  );
  registerStartupStopHandle(
    startErrorTraceMaintenance(),
    "error trace maintenance"
  );
  registerStartupStopHandle(
    startThumbnailBackfillSweep(),
    "thumbnail backfill"
  );
  // Files a transfer commit recorded and no placement wrote, after a crash
  // (WP2.4). Only a production server takes transfers.
  if (isProduction) {
    registerStartupStopHandle(
      startTransferPlacementSweeper(getAssetAdapter()),
      "transfer placement sweeper"
    );
  }
  // A production server keeps a deleted workflow, timeline or project for 30
  // days so its owner can restore it (PRD D4). A desktop server deletes at once.
  if (isProduction) setDocumentRetentionDays(DELETED_DOCUMENT_RETENTION_DAYS);
  // One allowance for every owner (PRD D5). Unset means unlimited.
  setStorageAllowanceBytes(parseStorageAllowance(process.env["NODETOOL_STORAGE_ALLOWANCE_BYTES"]));

  const runHistoryCleanup = (): void => {
    void runScheduledStorageCleanup(LOCAL_USER_ID)
      .then((result) => {
        if (result && result.total > 0) {
          log.info("Cleaned retained workflow and run history", result);
        }
      })
      .catch((error) => {
        log.warn(
          "Automatic history cleanup failed",
          error instanceof Error ? error : new Error(String(error))
        );
      });
    // Cloud project files: staged rows past seven days and objects no row
    // names (WP2.1). Only a production server holds them.
    if (isProduction) {
      void cleanupBlobs(getAssetAdapter())
        .then((result) => {
          if (result.stagedRowsDeleted > 0 || result.objectsDeleted > 0) {
            log.info("Blob store cleanup", { ...result });
          }
        })
        .catch((error) => {
          log.warn(
            "Blob store cleanup failed",
            error instanceof Error ? error : new Error(String(error))
          );
        });
    }
    void purgeDueDeletedDocuments()
      .then((purged) => {
        if (purged > 0) log.info("Purged deleted documents past their restore period", { purged });
      })
      .catch((error) => {
        log.warn(
          "Deleted document purge failed",
          error instanceof Error ? error : new Error(String(error))
        );
      });
    // `/oauth/register` is anonymous and writes a durable row, so the rows it
    // leaves behind need a sweep of their own: a client nobody ever approved
    // is dead weight. One with any grant — active or revoked — is kept.
    void McpOauthClient.gcUnused(UNUSED_OAUTH_CLIENT_TTL_MS)
      .then((deleted) => {
        if (deleted > 0) {
          log.info("Deleted unapproved MCP OAuth clients", { deleted });
        }
      })
      .catch((error) => {
        log.warn(
          "MCP OAuth client cleanup failed",
          error instanceof Error ? error : new Error(String(error))
        );
      });
  };
  assertWriterLockHealthy("before starting history cleanup");
  runHistoryCleanup();
  const historyTimer = setInterval(
    runHistoryCleanup,
    6 * 60 * 60 * 1000
  );
  historyTimer.unref?.();
  registerStartupTimer(historyTimer, clearInterval, "history cleanup timer");

  // Backfill, repair and content extraction for the library index run in
  // the indexer process (D13). Searches never wait for it: they read the
  // index as the inline writes and this reconcile left it.
  // Transient (`:memory:` / `""`) SQLite databases cannot be shared with a
  // child process, so keep indexing in-process (`off`) in that mode (A1R2-10).
  await assertWriterLockHealthyAsync("before starting search indexer");
  const indexerMode =
    sqliteIsTransient || usingDaemonDb ? "off" : searchIndexerMode();
  if (indexerMode === "child") {
    assertWriterLockHealthy("before forking search indexer");
    searchIndexer = superviseSearchIndexer(
      resolvedSqliteDbPath
        ? { dbPath: resolvedSqliteDbPath, canStart: canStartSearchIndexer }
        : { canStart: canStartSearchIndexer }
    );
  }
  installLibraryQueryEmbedder(searchIndexer);
  if (indexerMode === "off") {
    assertWriterLockHealthy("before starting library reconcile timers");
    // No indexer: keep metadata current here. File content is not indexed.
    const runLibraryReconcile = (): void => {
      void reconcileLibraryIndex()
        .then((result) => {
          if (result.indexed + result.removed > 0) {
            log.info("Library index reconciled", { ...result });
          }
        })
        .catch((error) => {
          log.warn(
            "Library index reconcile failed",
            error instanceof Error ? error : new Error(String(error))
          );
        });
    };
    const reconcileInitTimer = setTimeout(runLibraryReconcile, 5_000);
    reconcileInitTimer.unref?.();
    registerStartupTimer(
      reconcileInitTimer,
      clearTimeout,
      "library reconcile init timer"
    );
    const reconcileTimer = setInterval(runLibraryReconcile, 15 * 60 * 1000);
    reconcileTimer.unref?.();
    registerStartupTimer(
      reconcileTimer,
      clearInterval,
      "library reconcile timer"
    );
  }

  assertWriterLockHealthy("before running seeds");
  // Seed built-in workflows — non-fatal; a seed failure should not prevent startup.
  try {
    await runSeeds();
    log.info(`Seeds applied [${startupMs()}]`);
  } catch (err) {
    log.warn(
      "Seeds failed (non-fatal)",
      err instanceof Error ? err : new Error(String(err))
    );
  }

  assertWriterLockHealthy("before syncing custom providers");

  // User-defined OpenAI-compatible providers for the local user, so a workflow
  // run through a headless entrance reaches them without a settings request
  // first. Each request re-syncs the caller's own catalog.
  try {
    const ids = await syncCustomProviderRegistry(LOCAL_USER_ID);
    if (ids.length > 0) {
      log.info(`Registered custom providers: ${ids.join(", ")}`);
    }
  } catch (err) {
    log.warn(
      "Custom provider sync failed (non-fatal)",
      err instanceof Error ? err : new Error(String(err))
    );
  }
}

// Persistence for every context this process builds. Each entrance used to
// wire its own, and the ones that forgot produced runs that could not save an
// asset — the same workflow ran from the editor and threw over HTTP. A
// context that wires its own still wins.
setDefaultModelInterfaces(resolveSessionModelInterfaces(LOCAL_DAEMON_OWNER_ID));

const metadataRoots = await pipMetadataRoots;

// Also scan local TS node packages that have nodetool/package_metadata
const localPackagesDir = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../"
);
if (existsSync(localPackagesDir)) {
  try {
    for (const entry of readdirSync(localPackagesDir, {
      withFileTypes: true
    })) {
      if (!entry.isDirectory()) continue;
      const metaDir = join(
        localPackagesDir,
        entry.name,
        "nodetool",
        "package_metadata"
      );
      if (existsSync(metaDir)) {
        const resolved = resolve(localPackagesDir, entry.name);
        if (!metadataRoots.includes(resolved)) {
          metadataRoots.push(resolved);
        }
      }
    }
  } catch {
    // ignore scan errors
  }
}

log.info(`Metadata roots detected [${startupMs()}]`, {
  roots: metadataRoots
});

// ---------------------------------------------------------------------------
// Node registry
// ---------------------------------------------------------------------------

const registry = await bootstrapNodeRegistry({
  packSource,
  metadataRoots,
  log
});
log.info(`Node registry ready [${startupMs()}]`);

await packSource.registerProviders({ production: isProduction });

// ---------------------------------------------------------------------------
// Python bridge
// ---------------------------------------------------------------------------

const localBridge = createPythonBridge({
  workerArgs: process.env["NODETOOL_WORKER_NAMESPACES"]
    ? ["--namespaces", process.env["NODETOOL_WORKER_NAMESPACES"]]
    : [],
  workerEnv: () => resolveWorkerSettingsEnv(LOCAL_USER_ID)
});

// The ONE stable bridge reference handed to every consumer. It delegates to the
// local bridge by default; attaching a worker swaps in a dedicated WebSocket
// bridge to that worker (so ALL Python work — execution AND model management —
// targets the worker's GPU) and detach swaps back. Because the reference is
// stable and re-emits its target's events, consumers never re-read it and
// listeners are wired exactly once.
const pythonBridge = new SwappableBridge(localBridge);
/**
 * Python-only providers (`huggingface-local`) exist only once the worker has
 * listed them. A run that selects one must wait for this, not just for the
 * connection: registration follows the connect, and a run that arrives in
 * between is refused for an unknown provider.
 */
const registerPythonProvidersOnce = createProviderRegistrar(async () => {
  const registered = await registerPythonProviders(pythonBridge);
  if (registered.length > 0) {
    log.info(`Registered Python providers: ${registered.join(", ")}`);
  }
  return registered;
});

let pythonBridgeReady = false;

// Worker bridge bookkeeping so it can be closed after swapping away. Only the
// remote WebSocket bridge is tracked here; the local stdio bridge is owned by
// `localBridge` above and never closed on swap.
let workerBridge: WebsocketPythonBridge | null = null;
const isLocalActive = (): boolean => pythonBridge.target === localBridge;
const getPythonBridgeReady = (): boolean =>
  isLocalActive() ? pythonBridgeReady : pythonBridge.isConnected;

// ---------------------------------------------------------------------------
// Worker provisioning (GPU workers via @nodetool-ai/compute)
// ---------------------------------------------------------------------------

const workerManager = new WorkerManager();

/**
 * Re-point the Python bridge for worker attach/detach by SWAPPING the
 * SwappableBridge's target (a local stdio bridge cannot be re-pointed in place).
 *
 * On attach: build a dedicated WebSocket bridge to the worker, connect it
 * (discover + status), swap it in as the target — so subsequent execution and
 * model-management calls run on the worker — then close the previous worker
 * bridge. Throws (failing the attach) if the worker can't be reached. On detach
 * (`null`): swap back to the local bridge and dispose the worker bridge.
 *
 * `swap()` itself never connects or closes a bridge — lifecycle is owned here:
 * connect before swapping in, close after swapping away.
 */
async function repointPythonBridge(
  target: WorkerConnection | null
): Promise<void> {
  if (target) {
    const next = new WebsocketPythonBridge({
      wsUrl: target.wsUrl,
      workerToken: target.token ?? undefined
    });
    try {
      await next.connect();
    } catch (err) {
      next.close();
      throw err;
    }
    const previous = workerBridge;
    workerBridge = next;
    pythonBridge.swap(next);
    if (previous) previous.close();
    log.info("Python bridge re-pointed to attached worker");
    return;
  }
  const previous = workerBridge;
  workerBridge = null;
  pythonBridge.swap(localBridge);
  if (previous) previous.close();
  log.info("Python bridge re-pointed back to the local worker");
}

/** Bound for the readiness probe: TCP/WS handshake + discover RPC. */
const WORKER_PROBE_TIMEOUT_MS = 8000;

/**
 * Probe a `running` worker's readiness by opening a transient bridge to its
 * `{wsUrl, token}` — the same handshake attach performs — then closing it. A
 * resolved connect (WS open + `discover` answered) means the worker process is
 * actually serving, not merely that the pod's port is mapped. Never throws:
 * failures (still booting, unreachable) report `{ healthy: false }`.
 */
async function probeWorkerHealth(
  target: WorkerConnection
): Promise<WorkerHealth> {
  if (!target.wsUrl) {
    return { healthy: false, error: "Worker has no WebSocket URL yet" };
  }
  const probe = new WebsocketPythonBridge({
    wsUrl: target.wsUrl,
    workerToken: target.token ?? undefined,
    // One-shot probe: no reconnect, bounded handshake.
    autoRestart: false,
    startupTimeoutMs: WORKER_PROBE_TIMEOUT_MS,
    reconnectRpcTimeoutMs: WORKER_PROBE_TIMEOUT_MS
  });
  // A probe must never escalate a socket 'error' into a crash.
  probe.on("error", () => {});
  try {
    await probe.connect();
    return {
      healthy: true,
      protocolVersion: probe.supportsModelManagement() ? 2 : 1
    };
  } catch (err) {
    return {
      healthy: false,
      error: err instanceof Error ? err.message : String(err)
    };
  } finally {
    try {
      probe.close();
    } catch {
      /* best-effort cleanup */
    }
  }
}

function logPythonBridgeDiagnostics(context: string): void {
  const loadErrors = localBridge.getLoadErrors?.() ?? [];
  if (loadErrors.length === 0) return;
  log.warn(`Python bridge ${context} with ${loadErrors.length} load error(s)`);
  for (const entry of loadErrors.slice(0, 10)) {
    log.warn(
      `[python-worker][load-error] ${entry.module} (${entry.phase}): ${entry.error}`
    );
  }
  if (loadErrors.length > 10) {
    log.warn(
      `[python-worker][load-error] ... ${loadErrors.length - 10} additional load error(s) omitted`
    );
  }
}

pythonBridge.on("stderr", (msg: string) => {
  for (const line of msg.split("\n")) {
    logPythonWorkerStderr(line, log);
  }
});

pythonBridge.on("error", (err: Error) => {
  log.error(`Python bridge protocol error: ${err.message}`);
  pythonBridgeReady = false;
});

pythonBridge.on("exit", (code: number) => {
  log.warn(`Python worker exited with code ${code}`);
  pythonBridgeReady = false;
});

// Keep the attached worker's `last_activity_at` fresh so the cost guard's
// reaper measures idle time from real bridge traffic, not from creation. The
// throttling and the best-effort write live in @nodetool-ai/compute so the CLI
// gets the same behaviour; a local stdio bridge emits no "activity", so this is
// inert there.
attachWorkerActivityHeartbeat(pythonBridge, {
  resolveInstanceId: async () =>
    (await workerManager.getActiveWorker())?.id ?? null
});

// ---------------------------------------------------------------------------
// TLS configuration
// ---------------------------------------------------------------------------

function findCert(envVar: string, filename: string): string | undefined {
  const fromEnv = process.env[envVar];
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  // Walk up from cwd looking for the cert file
  let dir = resolve(process.cwd());
  for (let i = 0; i < 5; i++) {
    const candidate = join(dir, filename);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

const tlsCertPath = findCert("TLS_CERT", "cert.pem");
const tlsKeyPath = findCert("TLS_KEY", "key.pem");
const tlsEnabled = Boolean(tlsCertPath && tlsKeyPath);

let httpsOptions: { cert: Buffer; key: Buffer } | undefined;
if (tlsEnabled && tlsCertPath && tlsKeyPath) {
  httpsOptions = {
    cert: readFileSync(tlsCertPath),
    key: readFileSync(tlsKeyPath)
  };
  log.info("TLS enabled", { cert: tlsCertPath, key: tlsKeyPath });
}

// ---------------------------------------------------------------------------
// Host / port
// ---------------------------------------------------------------------------

const port = Number(process.env["PORT"] ?? 7777);

// In production, bind to all interfaces unless HOST is explicitly set
const host = process.env["HOST"] ?? (isProduction ? "0.0.0.0" : "127.0.0.1");

// The `/mcp` streamable-HTTP mount. Off in production by default: it carries
// the full agent toolbelt for whichever user it binds, so a deployment opts in
// with NODETOOL_ENABLE_MCP=1 and authenticates the agent like any other client.
// The gate is shared with the settings UI, which reports it (see lib/mcp-mount).
const mcpHttpEnabled = isMcpHttpEnabled();

// The `WWW-Authenticate` challenge for an unauthenticated or invalid `/mcp`
// request (docs/mcp-oauth-design.md § "401 challenge") comes from
// `oauth/gate.ts` — the same gate the AS routes use, so the server never
// advertises a discovery flow the AS answers with 404. A server where the
// flow cannot complete answers the plain 401 it always has.

// Reverse proxies whose X-Forwarded-For header may be trusted to determine the
// real client IP. Comma-separated IPs/CIDRs (e.g. "127.0.0.1,10.0.0.0/8").
// When empty, X-Forwarded-For is NOT trusted: req.ip falls back to the socket
// peer address so clients cannot spoof their origin via headers.
const trustedProxies = parseTrustedProxies(
  process.env["NODETOOL_TRUSTED_PROXIES"]
);

// ---------------------------------------------------------------------------
// Fastify app
// ---------------------------------------------------------------------------

const serverOptions = {
  // Only trust X-Forwarded-For from explicitly configured proxies. With no
  // proxies configured this is `false`, so req.ip is the unspoofable socket
  // peer address.
  trustProxy: trustedProxies.length > 0 ? trustedProxies : false,
  bodyLimit: 100 * 1024 * 1024, // 100 MB
  logger: false,
  // tRPC's httpBatchLink encodes all batched procedure names into a single
  // URL path segment joined with commas (e.g. `/trpc/foo,bar,baz`). Fastify's
  // default `maxParamLength` of 100 rejects larger batches with a 404, and 2000
  // was not enough either: one model-picker mount produced a ~2900 char path.
  // The clients cap a batch at 20 procedures (`maxItems`); this is the backstop.
  routerOptions: {
    ignoreTrailingSlash: true,
    maxParamLength: 8000
  },
  genReqId: (req: {
    headers: Record<string, string | string[] | undefined>;
  }) => {
    return (req.headers["x-request-id"] as string) || crypto.randomUUID();
  }
};

const app: FastifyInstance = (
  Fastify as (...args: unknown[]) => FastifyInstance
)(httpsOptions ? { https: httpsOptions, ...serverOptions } : serverOptions);

// First hook, so every later hook and handler runs inside the request span.

// ---------------------------------------------------------------------------
// Request ID correlation
// ---------------------------------------------------------------------------

app.addHook("onRequest", async (request) => {
  request.log.info(
    { reqId: request.id, method: request.method, url: request.url },
    "incoming request"
  );
  if (!dbReady) {
    const pathname = request.url.split("?")[0] ?? "/";
    if (
      pathname !== "/ready" &&
      pathname !== "/health" &&
      pathname !== "/api/health"
    ) {
      await dbReadyPromise;
    }
  }
});

// A REST handler that throws a 5xx leaves a redacted trace. 4xx errors are
// the caller's mistake and are not traced.
app.addHook("onError", async (request, _reply, error) => {
  const status = error.statusCode ?? 500;
  if (status < 500) return;
  captureError(error, {
    source: "http",
    userId: request.userId ?? null,
    context: {
      route: request.routeOptions.url ?? request.url.split("?")[0],
      method: request.method,
      http_status: status,
      request_id: request.id
    }
  });
});

app.addHook("onSend", async (request, reply) => {
  reply.header("X-Request-Id", request.id);

  // Baseline security response headers. The web app's CSP lives in a `<meta>`
  // tag, which browsers ignore for `frame-ancestors` — that directive is only
  // honoured in a header, so clickjacking protection has to be set here.
  //
  // `/api/storage/*` is exempt: those bytes are designed to be embedded from
  // other origins (MCP App iframes, the Electron renderer, external preview
  // clients — see storage-api.ts), and the endpoint deliberately serves
  // unknown extensions as `application/octet-stream` for `<img>`/`<video>` to
  // sniff. Both `nosniff` and the frame headers would break that contract.
  const path = request.url.split("?")[0] ?? "/";
  const activeInstance = discovery.current;
  if (activeInstance && path.startsWith("/trpc")) {
    const nonce = request.headers[INSTANCE_NONCE_HEADER];
    if (isValidInstanceNonce(nonce)) {
      reply.header(INSTANCE_PROOF_HEADER, activeInstance.instanceProof(nonce));
    }
  }
  if (!path.startsWith("/api/storage/")) {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "SAMEORIGIN");
    // A route that sets its own policy (an SVG served with `sandbox`) keeps
    // it: replacing it would let the file's script run on this origin.
    if (!reply.hasHeader("Content-Security-Policy")) {
      reply.header("Content-Security-Policy", "frame-ancestors 'self'");
    }
  }
  reply.header("Referrer-Policy", "strict-origin-when-cross-origin");
});

// CORS must be registered before hooks that can short-circuit. Auth failures
// and rate-limit responses still need ACAO for first-party web deployments.
await app.register(fastifyCors, { origin: corsOriginDelegate });

// ---------------------------------------------------------------------------
// Per-IP HTTP rate limiting
// ---------------------------------------------------------------------------
// Registered before the auth hook so floods are rejected with 429 before any
// token verification work. Localhost is exempt; tune via NODETOOL_RATE_LIMIT_*.
const httpRateLimit = getHttpRateLimitConfig();
// Always register so every request path (including the auth hook) shares one
// limiter. When disabled via env, use a cap large enough to be inert in
// practice while keeping CodeQL/static setup able to see the plugin.
const httpRateLimitMax = httpRateLimit.enabled
  ? httpRateLimit.max
  : Number.MAX_SAFE_INTEGER;
await app.register(fastifyRateLimit, {
  global: true,
  max: httpRateLimitMax,
  timeWindow: httpRateLimit.timeWindow,
  keyGenerator: (req) => rateLimitKey(req, httpRateLimit.trustProxy),
  allowList: (req) =>
    isRateLimitExempt(rateLimitKey(req, httpRateLimit.trustProxy))
});
log.info(
  httpRateLimit.enabled
    ? "Per-IP HTTP rate limiting enabled"
    : "Per-IP HTTP rate limiting disabled (limiter registered with no practical cap)",
  {
    max: httpRateLimitMax,
    timeWindowMs: httpRateLimit.timeWindow,
    trustProxy: httpRateLimit.trustProxy
  }
);

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

const supabaseUrl = process.env["SUPABASE_URL"];
const supabaseKey = process.env["SUPABASE_KEY"];
const supabaseMode = Boolean(supabaseUrl && supabaseKey);
const supabaseProvider = supabaseMode
  ? new SupabaseAuthProvider({
      supabaseUrl: supabaseUrl!,
      supabaseKey: supabaseKey!
    })
  : null;

// OpenID Connect single sign-on: the self-hosted alternative to Supabase.
// readOidcConfig throws on a partial or invalid configuration, so a server
// meant to enforce SSO never comes up open.
const oidcConfig = readOidcConfig(process.env);
if (oidcConfig && supabaseMode) {
  throw new Error(
    "Both Supabase auth (SUPABASE_URL + SUPABASE_KEY) and SSO (OIDC_ISSUER + " +
      "OIDC_CLIENT_ID) are configured. Configure one identity provider."
  );
}
const oidcMode = oidcConfig !== null;
// Desktop sign-ins and MCP grants end at this age, however often they
// refresh. Read once here so an invalid value stops the server at boot
// rather than failing each refresh.
const oauthGrantMaxAge = oauthGrantMaxAgeMs(process.env);
if (oauthGrantMaxAge !== null) {
  log.info("Desktop sign-ins and MCP grants have a maximum age", {
    days: oauthGrantMaxAge / 86_400_000
  });
}
const oidcClient = oidcConfig ? new OidcClient(oidcConfig) : null;

// SSO session tokens are signed with a key derived from the master key, so
// rotating the master key signs everyone out.
let cachedOidcSessionKey: Buffer | null = null;
const oidcSessionSigningKey = (): Buffer =>
  (cachedOidcSessionKey ??= deriveKey(getMasterKey(), "nodetool-oidc-session"));
let cachedOidcLoginStateKey: Buffer | null = null;
const oidcLoginStateKey = (): Buffer =>
  (cachedOidcLoginStateKey ??= deriveKey(
    getMasterKey(),
    "nodetool-oidc-login-state"
  ));
const oidcSessionProvider = oidcMode
  ? new OidcSessionTokenProvider(oidcSessionSigningKey)
  : null;
if (oidcConfig) {
  log.info("SSO enabled", {
    issuer: oidcConfig.issuer,
    redirectUri: oidcConfig.redirectUri
  });
}

const localProvider =
  supabaseProvider || oidcSessionProvider ? null : new LocalAuthProvider();

// A server that enforces auth but never got an anon key serves a healthy
// /health and a well-formed /api/config while no user can log in. Say so at
// boot, where an operator reading the deploy log will see it.
const missingAnonKey = describeMissingAnonKey();
if (missingAnonKey) {
  log.error(missingAnonKey);
}

// Auth is enforced whenever a remote identity provider is configured.
const enforceAuth = supabaseMode || oidcMode;

// Whether loopback connections may bypass auth as user "1". Explicit
// NODETOOL_TRUST_LOCALHOST wins; otherwise this defaults off when auth is
// enforced (so reverse-proxied/containerized deployments — where the proxy
// connects from loopback — don't silently disable auth) and on for local dev.
const trustLocalhost = resolveTrustLocalhost({
  envValue: process.env["NODETOOL_TRUST_LOCALHOST"],
  enforceAuth
});

if (enforceAuth && trustLocalhost) {
  log.warn(
    "NODETOOL_TRUST_LOCALHOST is enabled while auth is enforced: any " +
      "connection from loopback (including a reverse proxy) bypasses " +
      "authentication. Unset it unless the proxy is fully trusted."
  );
}

// Source networks trusted to run as the local user "1" without a token. Needed
// for containerized self-hosting: Docker NATs a published-port connection to
// the bridge gateway (e.g. 172.17.0.1), so it never arrives from loopback and
// the isLoopbackAddress bypass can't fire. Honored ONLY in Local mode — when
// auth is enforced a CIDR must never bypass a real login, so the list is empty.
const trustLocalNetworks = enforceAuth
  ? []
  : parseTrustedLocalNetworks(process.env["NODETOOL_TRUST_LOCAL_NETWORKS"]);

// Extra `Host` names (beyond loopback names and IP literals) under which the
// trust bypasses above still apply, e.g. a LAN name for a compose install.
const allowedHosts = parseAllowedHosts(process.env["NODETOOL_ALLOWED_HOSTS"]);
let warnedForeignHost = false;
// The secret the desktop app adds to its own windows' requests (see
// lib/local-client-origin.ts). Unset outside Electron.
const localClientToken = resolveServerAuthToken(
  process.env["NODETOOL_LOCAL_CLIENT_TOKEN"]
);
let warnedForeignOrigin = false;

// The bearer token `nodetool deploy` starts a container with. Local mode only,
// like the trusted networks above: Supabase and SSO modes need a real login.
const serverAuthToken = enforceAuth
  ? null
  : resolveServerAuthToken(process.env["SERVER_AUTH_TOKEN"]);

// API users created with `nodetool deploy users-add` (the tRPC users router)
// live in USERS_FILE. Local mode only, for the same reason as the token above.
const apiUsers = enforceAuth ? null : new FileUserManager();

if (enforceAuth && process.env["SERVER_AUTH_TOKEN"]) {
  log.warn(
    "SERVER_AUTH_TOKEN is set while auth is enforced (Supabase or SSO mode); it is " +
      "ignored. Clients must sign in."
  );
}

if (enforceAuth && process.env["NODETOOL_TRUST_LOCAL_NETWORKS"]) {
  log.warn(
    "NODETOOL_TRUST_LOCAL_NETWORKS is set while auth is enforced (Supabase " +
      "or SSO mode); it is ignored so every request must present a valid token."
  );
} else if (trustLocalNetworks.length > 0) {
  log.warn(
    `Local mode: trusting connections from ${trustLocalNetworks.join(", ")} ` +
      'as user "1" without authentication. Only expose this instance to ' +
      "networks you trust."
  );
}

// Messaging integrations (Telegram, later Discord). The service token is what
// enables the surface: without it there are no integration routes and no
// delegated tokens to verify.
const integrationServiceToken = process.env["NODETOOL_INTEGRATION_TOKEN"];
const integrationsEnabled = Boolean(
  integrationServiceToken && integrationServiceToken.length >= 16
);
if (integrationServiceToken && !integrationsEnabled) {
  log.warn(
    "NODETOOL_INTEGRATION_TOKEN is shorter than 16 characters and was " +
      "ignored; the /api/integrations routes are not registered."
  );
}

// Delegated tokens are signed with a key derived from the master key, so
// rotating the master key revokes every outstanding one. Derived lazily: a
// server that never mints one never reads the key.
let cachedDelegatedKey: Buffer | null = null;
const delegatedSigningKey = (): Buffer =>
  (cachedDelegatedKey ??= deriveKey(
    getMasterKey(),
    "nodetool-delegated-token"
  ));

const delegatedProvider = integrationsEnabled
  ? new DelegatedTokenProvider(delegatedSigningKey)
  : null;

// A deployed mini app's run sessions are signed with their own key, derived
// from the same master key under a different label. Rotating the master key
// invalidates every outstanding session; a distinct label keeps a session
// token from ever verifying as a delegated one, or the reverse.
let cachedAppSessionKey: Buffer | null = null;
const appSessionSigningKey = (): Buffer =>
  (cachedAppSessionKey ??= deriveKey(getMasterKey(), "nodetool-app-session"));

// Public app deployments exist only in production; outside it the routes are
// still registered and every handler refuses, so the surface is decided by one
// predicate at request time rather than by boot order.
const appSessionProvider = new AppSessionTokenProvider(appSessionSigningKey);

// People who joined a shared document through a guest link. Their session is
// this server's own, so it works in Local, SSO and Supabase mode alike.
const guestSessionProvider = new GuestSessionTokenProvider(
  guestSessionSigningKey
);

app.decorateRequest("userId", null);
app.decorateRequest("authToken", null);
app.decorateRequest("nativeSessionId", null);
app.decorateRequest("authKind", null);
app.decorateRequest("nativeTokenExpiresAt", null);
app.decorateRequest("appSession", null);

// Global @fastify/rate-limit (registered above) runs before this hook on every
// request, including public auth exemptions handled by isPublicAuthExemptRoute.
// CodeQL js/missing-rate-limiting does not attribute a global Fastify plugin to
// a hook handler, so it would read this as unlimited. It ships in
// security-extended, which our default-setup code scanning does not run, so it
// never fires here. Nothing excludes it either: default setup reads no config
// file, so suppressing an alert means dismissing it in the Security UI.
app.addHook("onRequest", async (req, reply) => {
  // Let CORS preflight through — the @fastify/cors plugin handles OPTIONS responses
  if (req.method === "OPTIONS") return;

  // Public routes — no auth required (still rate-limited globally above).
  // Match the decoded path the router uses, or `/%61pi/...` skips auth.
  const pathname = routedPathname(req.url);
  if (
    pathname !== null &&
    (isPublicAuthExemptRoute(pathname, req.method) ||
      (isExtensionBridgeAvailable() && isExtensionBridgeRoute(pathname, req.method)) ||
      (isSdkV1DiscoveryRequest(pathname, req.method) &&
        !isSdkV1AuthenticationRequired(process.env, enforceAuth)))
  ) {
    return;
  }

  // Static frontend assets don't require auth (served by fastifyStatic).
  if (hasStaticApp && isStaticAppRequest(pathname, req.method)) {
    return;
  }

  // A guest session (`ntg_`) is decided before the local bypass below. A guest
  // who reaches a local server through a tunnel or a proxy arrives from
  // loopback, and must not become the local owner. A bad one is refused as
  // itself and never falls through, for the same reason.
  const guest = await decideGuestBearer(req, pathname, guestSessionProvider);
  if (guest.kind === "grant") {
    req.userId = guest.userId;
    req.authKind = "guest";
    req.authToken = guest.token;
    return;
  }
  if (guest.kind === "deny") {
    if (guest.status === 403) {
      denyWithStatus(req, reply, 403, { error: guest.error });
    } else {
      denyUnauthorized(req, reply, { error: guest.error });
    }
    return;
  }

  // req.ip reflects X-Forwarded-For only when the request arrived through a
  // configured trusted proxy (see NODETOOL_TRUSTED_PROXIES); otherwise it is
  // the unspoofable socket peer address.
  const clientIp = req.ip;

  // Loopback connections bypass auth as user "1" only when explicitly trusted.
  // Behind a reverse proxy/container/SSH tunnel the proxy itself connects from
  // loopback, so this is gated by NODETOOL_TRUST_LOCALHOST (off by default when
  // auth is enforced). Docker's bridge NAT means the peer is the gateway rather
  // than loopback, so NODETOOL_TRUST_LOCAL_NETWORKS additionally trusts that
  // source range (Local mode only).
  //
  // The bypass also requires a `Host` that names this machine. Under DNS
  // rebinding a website's own domain resolves to 127.0.0.1, so its requests
  // arrive from loopback but carry its domain as `Host`. It also requires that
  // a browser caller be the user's own client, judged by `Origin` or the
  // desktop app's launch token, since any open page can reach loopback. Both
  // failures fall through to token auth below.
  if (
    (trustLocalhost && isLoopbackAddress(clientIp)) ||
    isTrustedLocalAddress(clientIp, trustLocalNetworks)
  ) {
    const presented = req.headers[LOCAL_CLIENT_TOKEN_HEADER];
    const fetchSite = req.headers["sec-fetch-site"];
    const fromLocalClient = isLocalClientRequest({
      origin: req.headers.origin,
      host: req.headers.host,
      presentedToken: typeof presented === "string" ? presented : undefined,
      expectedToken: localClientToken,
      fetchSite: typeof fetchSite === "string" ? fetchSite : undefined
    });
    const localHost = isLocalHostHeader(req.headers.host, allowedHosts);
    if (localHost && fromLocalClient) {
      req.userId = "1";
      req.authKind = "local";
      return;
    }
    if (localHost && !warnedForeignOrigin) {
      warnedForeignOrigin = true;
      log.warn(
        "Refused the local trust bypass for a browser page from another origin. " +
          "Add the origin to NODETOOL_ALLOWED_ORIGINS if it is your own client.",
        { origin: req.headers.origin?.slice(0, 255) }
      );
    }
    if (!localHost && !warnedForeignHost) {
      warnedForeignHost = true;
      log.warn(
        "Refused the local trust bypass for a Host that is not this machine. " +
          "Add the name to NODETOOL_ALLOWED_HOSTS if you reach this server by it.",
        { host: req.headers.host?.slice(0, 255) }
      );
    }
  }

  // Extract token from the appropriate source
  const isWs = isWebSocketUpgrade(req);
  const searchParams = new URLSearchParams(req.url.split("?")[1] ?? "");
  const provider = supabaseProvider ?? oidcSessionProvider ?? localProvider!;
  const token = isWs
    ? provider.extractTokenFromWs(
        req.headers as Record<string, string>,
        searchParams
      )
    : provider.extractTokenFromHeaders(req.headers as Record<string, string>);

  // A guest's `<img>` and `<video>` requests carry the media cookie only.
  if (!token) {
    const mediaGuest = await guestOfMediaRead(
      req,
      pathname,
      guestSessionProvider
    );
    if (mediaGuest) {
      req.userId = mediaGuest;
      req.authKind = "guest";
      return;
    }
  }

  // Bearer credentials of this server's OAuth flow, decided by prefix
  // (`oauth/bearer.ts`). MCP access tokens (`nta_`) authorize `/mcp` ONLY —
  // the audience binding is structural, not claim-parsing
  // (docs/mcp-oauth-design.md § "Token model and storage"). Native device
  // session tokens (`ntd_`) authorize every route (including `/mcp`), and mark the
  // request with `nativeSessionId` so procedures that create credentials can
  // refuse it. Refresh tokens and revocation handles are never bearer
  // credentials. A denied one is never passed to the checks below: that
  // would let an audience-scoped credential be probed against the API.
  if (token) {
    // The method decides whether a native token may be answered from the
    // cache: a write never is.
    const decision = await decideOauthBearer(token, pathname ?? "/", req.method);
    if (decision.kind === "grant") {
      req.userId = decision.userId;
      req.authKind = decision.nativeSessionId ? "native" : "mcp";
      req.authToken = token;
      req.nativeSessionId = decision.nativeSessionId;
      req.nativeTokenExpiresAt = decision.nativeTokenExpiresAt;
      return;
    }
    if (decision.kind === "deny") {
      denyUnauthorized(
        req,
        reply,
        { error: "invalid_token" },
        decision.challenge
      );
      return;
    }
  }

  // Access tokens (`ntk_`) are the credential a person mints in the app and
  // pastes into an MCP client's config. They authenticate in every auth mode,
  // including local: a self-hoster exposing /mcp beyond loopback should be
  // able to hand out a revocable per-agent token rather than widen
  // NODETOOL_TRUST_LOCAL_NETWORKS. A token that fails here falls through, so
  // an expired or revoked one is refused by the mode's own rules.
  if (token && isAccessToken(token)) {
    const accessToken = await AccessToken.verify(token);
    if (accessToken) {
      req.userId = accessToken.user_id;
      req.authKind = "access_token";
      req.authToken = token;
      void accessToken.touch().catch(() => {
        // last_used_at is a convenience for the revoke UI; a failed write
        // must not fail the request it was recording.
      });
      return;
    }
  }

  // A deployed mini app's session token (`nda_`) authenticates a visitor who
  // has the app's hidden URL. It carries the owner's user id *and* the one
  // application it may act on, and its whole point is that it reaches nothing
  // else — so the confinement is applied right here, at the door, rather than
  // trusted to every handler downstream. `/ws` is the only path it opens: the
  // run transport, and exactly that path — `/ws/download` is model downloads,
  // which a visitor to somebody's app has no business opening. The public app routes
  // need no token at all (they are auth-exempt above), and every other path —
  // tRPC, the REST library, assets, settings — is refused, because the
  // owner's account is not what the visitor was given a link to.
  //
  // A failed verification does *not* fall through to the providers below. An
  // expired or tampered app session must be refused as itself; letting it
  // reach the session check would turn a confined credential into a probe
  // against the rest of the API.
  if (token && isAppSessionToken(token)) {
    const session = await appSessionProvider.verifyToken(token);
    if (
      session.ok &&
      session.applicationId &&
      session.userId &&
      appDeploymentsEnabled() &&
      pathname === "/ws"
    ) {
      req.userId = session.userId;
      req.authKind = "app_session";
      req.authToken = token;
      req.appSession = {
        applicationId: session.applicationId,
        version: session.applicationVersion ?? 0
      };
      return;
    }
    denyUnauthorized(req, reply, { error: "Unauthorized" });
    return;
  }

  // Delegated tokens (a messaging bridge acting as the linked user) are
  // checked only when they announce themselves by prefix. Anything else —
  // including a delegated token that is expired or tampered with — falls
  // through to the configured provider, which rejects it.
  if (delegatedProvider && token && isDelegatedToken(token)) {
    const delegated = await delegatedProvider.verifyToken(token);
    if (delegated.ok) {
      req.userId = delegated.userId ?? null;
      req.authKind = "delegated";
      req.authToken = token;
      return;
    }
  }

  // /mcp gets a WWW-Authenticate challenge on every unauthenticated/invalid
  // denial below it — but only when the OAuth flow can actually complete
  // (see mcpBearerChallenge). Every other path is unaffected.
  const challenge = pathname?.startsWith("/mcp")
    ? mcpBearerChallenge()
    : undefined;

  if (supabaseMode) {
    if (!token) {
      denyUnauthorized(req, reply, { error: "Unauthorized" }, challenge);
      return;
    }
    const result = await supabaseProvider!.verifyToken(token);
    if (!result.ok) {
      denyUnauthorized(
        req,
        reply,
        { error: result.error ?? "Unauthorized" },
        challenge
      );
      return;
    }
    req.userId = result.userId ?? null;
    req.authKind = "session";
    req.authToken = token;
    return;
  }

  if (oidcMode) {
    if (!token || !isOidcSessionToken(token)) {
      denyUnauthorized(req, reply, { error: "Unauthorized" }, challenge);
      return;
    }
    const result = await oidcSessionProvider!.verifyToken(token);
    if (!result.ok) {
      denyUnauthorized(
        req,
        reply,
        { error: result.error ?? "Unauthorized" },
        challenge
      );
      return;
    }
    req.userId = result.userId ?? null;
    req.authKind = "session";
    req.authToken = token;
    return;
  }

  if (matchesServerAuthToken(token, serverAuthToken)) {
    req.userId = "1";
    req.authKind = "server_token";
    req.authToken = token;
    return;
  }

  const apiUser =
    token && apiUsers ? await apiUsers.verifyToken(token) : null;
  if (apiUser) {
    req.userId = apiUser.id;
    req.authKind = "api_user";
    req.authToken = token;
    return;
  }

  denyUnauthorized(
    req,
    reply,
    { error: "Remote access requires authentication" },
    challenge
  );
});

// Single-user daemon mode (R8, T12): every authenticated request must resolve
// to local owner "1", regardless of credential source (FileUserManager, DB
// access token, OAuth bearer, delegated token, or app session).
app.addHook("onRequest", enforceDaemonSingleUserOwner);

// An admin can disable an account in the user directory. Sessions are signed
// tokens that outlive that change, so every request the auth hook above
// resolved to a user is checked here.
app.addHook("onRequest", enforceAccountStatus);

// Every prediction row records whose provider key paid, so a user's quota
// leaves out spend on keys they saved themselves.
installQuotaLedger();

// On the cloud profile, provider keys in the environment are not served to
// users. Name any that are set, so a key left in .env shows in the deploy log.
const withheldCredentials = withheldServerCredentials();
if (withheldCredentials.length > 0) {
  log.warn("Provider keys set in the environment are withheld from users on the cloud profile", {
    keys: withheldCredentials
  });
}

registerHttpTracing(app, {
  async authorizeTraceParent(request, parent) {
    if (!request.userId || request.appSession) { return false; }
    return Boolean(await getRegisteredRunTrace(request.userId, parent.traceId));
  }
});

// Multi-instance only: a handshake asking to resume a run that another machine
// owns is answered with a fly-replay instruction instead of being accepted
// here, so the client reconnects onto the process holding the run's session.
// Registered after the auth hook because it scopes the lookup to req.userId.
// Inert (one env read, no DB) without NODETOOL_INSTANCE_ID / FLY_MACHINE_ID.
app.addHook("onRequest", async (req, reply) => {
  await replayUpgradeToOwner(req, reply);
});

// A machine that is draining takes no new sockets: the handshake is answered
// with 503 rather than accepted, so the client's reconnect backoff carries it
// to a machine that is staying. Its /health is already failing, so the proxy
// normally routes elsewhere before this is reached; this covers the window
// between the drain starting and the next health check.
app.addHook("onRequest", async (req, reply) => {
  if (!isDraining() || !isWebSocketUpgrade(req)) return;
  const path = req.url.split("?")[0] ?? "";
  if (path !== "/ws" && !path.startsWith("/ws/")) return;
  denyDraining(req, reply);
});

// WebSocket support
// permessage-deflate is opt-in: it shrinks run frames (repeated keys and ids)
// at the cost of CPU and per-connection zlib memory. Frames under 1 KiB stay
// uncompressed. Measure on the target host before enabling it.
const wsCompression = ["1", "true"].includes(
  process.env["NODETOOL_WS_COMPRESSION"]?.trim() ?? ""
);
await app.register(
  fastifyWebSocket,
  wsCompression
    ? {
        options: {
          perMessageDeflate: {
            threshold: 1024,
            serverNoContextTakeover: true,
            clientNoContextTakeover: true,
            concurrencyLimit: 4
          }
        }
      }
    : {}
);

// Parse all request bodies as raw Buffer — the Web API handlers do their own parsing
app.removeAllContentTypeParsers();
app.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) => {
  done(null, body);
});

// ---------------------------------------------------------------------------
// Examples directory detection
// ---------------------------------------------------------------------------

// Resolve examples directory so that example workflow JSON files can be served
// without requiring a Python installation.
//
// Resolution order:
//  1. NODETOOL_BASE_EXAMPLES_DIR env var (explicit override)
//  2. Co-located with server entry point — used when the backend is bundled
//     (e.g. resources/backend/server.mjs → resources/backend/examples/nodetool-base/)
//  3. Monorepo layout — used in development and dist runs where server.js lives
//     inside packages/websocket/src/ or packages/websocket/dist/
const _serverDir = dirname(fileURLToPath(import.meta.url));
const _envExamplesDir = process.env["NODETOOL_BASE_EXAMPLES_DIR"];
const _bundledExamplesDir = resolve(_serverDir, "examples", "nodetool-base");
const _bundledAssetsDir = resolve(_serverDir, "assets", "nodetool-base");
const _monoExamplesDir = resolve(
  _serverDir,
  "..",
  "..",
  "..",
  "packages",
  "base-nodes",
  "nodetool",
  "examples",
  "nodetool-base"
);
const _examplesDirCandidates: Array<string | null | undefined> = [
  _envExamplesDir && existsSync(_envExamplesDir) ? _envExamplesDir : null,
  existsSync(_bundledExamplesDir) ? _bundledExamplesDir : null,
  existsSync(_monoExamplesDir) ? _monoExamplesDir : null
];
const _resolvedExamplesDir =
  _examplesDirCandidates.find((d): d is string => Boolean(d)) ?? null;

if (_resolvedExamplesDir) {
  log.info(`Examples directory resolved: ${_resolvedExamplesDir}`);
} else {
  log.warn(
    "Examples directory not found — template workflows will be unavailable"
  );
}

// ---------------------------------------------------------------------------
// API options for HTTP route handlers
// ---------------------------------------------------------------------------

const sdkLiveRunnerRegistry = new SdkLiveRunnerRegistry();
const frontendRendererRegistry = new FrontendRendererRegistry();
const resolveExecutionTarget = createSdkV1ExecutionTargetReadiness({
  getActiveWorker: () => workerManager.getActiveWorker()
});

function listRegistryRecommendedModels(): UnifiedModel[] {
  const models: UnifiedModel[] = [];
  for (const metadata of registry.listMetadata()) {
    for (const candidate of metadata.recommended_models ?? []) {
      const parsed = unifiedModel.safeParse(candidate);
      if (parsed.success) {
        models.push({
          ...parsed.data,
          provider:
            parsed.data.provider == null ? undefined : parsed.data.provider
        });
      }
    }
  }
  return models;
}

const sdkModelDownloadService = createSdkV1ModelDownloadService({
  // Production gates server-side downloads off on every transport.
  enabled: !isProduction,
  startWorkerDownload: (userId, request, operationId, onProgress) =>
    relayWorkerDownload(
      {
        send: (data) => onProgress(JSON.parse(data) as ModelDownloadUpdate)
      },
      pythonBridge,
      workerManager,
      {
        command: "start_download",
        repo_id: request.repo_id,
        path: request.path ?? null,
        allow_patterns: request.allow_patterns ?? null,
        ignore_patterns: request.ignore_patterns ?? null,
        model_type: request.model_type,
        scope: "worker"
      },
      operationId,
      userId
    ),
  cancelWorkerDownload: (operationId) =>
    pythonBridge.cancelModelDownload(operationId)
});

const apiOptions: SdkV1RouteApiOptions = {
  metadataRoots,
  registry,
  getPythonBridgeReady,
  sdkV1Boundary: createSdkV1ImplementationBoundary(
    createSdkV1Service({
      getCapabilities: createNodeToolSdkV1CapabilitiesProvider({
        nodetoolVersion: getVersion(),
        registry,
        pythonBridge: () => (getPythonBridgeReady() ? "ready" : "starting"),
        profiles: {
          discovery: "available",
          execution: "available",
          preflight: "available",
          model_catalog: "available",
          model_download: isProduction ? "disabled" : "available",
          temporary_asset_upload: "available"
        },
        authModes: enforceAuth ? ["bearer"] : ["trusted_local"],
        assetUriSchemes: ["asset"],
        limits: {
          maxRpcBatch: 100,
          // The initial SDK profile deliberately prefers asset references for
          // media instead of promising an inline payload size.
          maxInlineBytes: 0,
          maxQueuedJobs: 0,
          maxJobEventReplay: 0,
          requestTimeoutSeconds: 30
        }
      }),
      preflightService: createNodeToolSdkV1PreflightService({
        registry,
        getPythonBridgeReady,
        getExecutionTargetReadiness: ({ request, principal }) => {
          const target = request.execution_target;
          if (target?.kind === "runner") {
            const ready = sdkLiveRunnerRegistry.has(
              target.runner_id,
              principal.userId
            );
            return {
              id: target.runner_id,
              name: "Live runner",
              ready,
              message: ready ? null : "Selected live runner is not available."
            };
          }
          return resolveExecutionTarget(target);
        },
        getExecutionCapacitySnapshot: ({ request, principal }) => {
          const target = request.execution_target;
          if (target?.kind !== "runner") {
            throw new Error(
              "Execution capacity requires a selected live runner."
            );
          }
          return sdkLiveRunnerRegistry.getCapacity({
            runnerId: target.runner_id,
            userId: principal.userId,
            workflowId: request.workflow_id,
            concurrent: target.concurrent
          });
        }
      }),
      modelCatalogService: {
        list: (args) =>
          getSdkV1ModelCatalog({
            ...args,
            recommendedModels: listRegistryRecommendedModels(),
            getWorkerModels: async () => {
              const activeWorker = await workerManager?.getActiveWorker();
              if (!activeWorker) {
                throw new SdkModelCatalogServiceError(
                  "No worker is attached to this server."
                );
              }
              if (!pythonBridge.supportsModelManagement()) {
                throw new SdkModelCatalogServiceError(
                  "The attached worker does not support model management."
                );
              }
              const models: UnifiedModel[] = [];
              for (const candidate of await pythonBridge.listCachedModels()) {
                const parsed = unifiedModel.safeParse(candidate);
                if (parsed.success) models.push(parsed.data as UnifiedModel);
              }
              return models;
            }
          })
      },
      modelDownloadService: sdkModelDownloadService,
      temporaryAssetService: createSdkV1TemporaryAssetService({
        getStorage: getTempAdapter
      })
    })
  )
};
if (_resolvedExamplesDir) {
  apiOptions.examplesDir = _resolvedExamplesDir;
  if (existsSync(_bundledAssetsDir)) {
    apiOptions.examplesAssetsFallbackDir = _bundledAssetsDir;
  }
}

// Constant package assets (`package://<pkg>/<file>`) are served read-only at
// `/api/assets/packages/<pkg>/<file>` from `<root>/<pkg>/<file>`. The bundled
// root sits next to server.mjs (no Python needed); the monorepo root is used
// in dev/dist runs.
const _bundledPackageAssetsRoot = resolve(_serverDir, "assets");
const _monoPackageAssetsRoot = resolve(
  _serverDir,
  "..",
  "..",
  "..",
  "packages",
  "base-nodes",
  "nodetool",
  "assets"
);
// The bundled typefaces (D8). Two layouts, checked rather than assumed: the
// packaged backend stages them beside `server.mjs`, a checkout keeps them in
// the timeline package's own `fonts/` directory. `registerBundledFonts` in
// `@nodetool-ai/timeline/fonts/node` resolves the same two for the Node
// rasterizers; this is the copy the HTTP route serves to the browser from.
const _bundledFontsDir = [
  resolve(_serverDir, "fonts"),
  resolve(_serverDir, "..", "..", "..", "packages", "timeline", "fonts")
].find((dir) => existsSync(dir));
if (_bundledFontsDir) {
  apiOptions.bundledFontsDir = _bundledFontsDir;
}

const _packageAssetsRoots = [
  existsSync(_bundledPackageAssetsRoot) ? _bundledPackageAssetsRoot : null,
  existsSync(_monoPackageAssetsRoot) ? _monoPackageAssetsRoot : null
].filter((d): d is string => Boolean(d));
if (_packageAssetsRoots.length > 0) {
  apiOptions.packageAssetsRoots = _packageAssetsRoots;
  // Let in-process workflow execution resolve `package://` refs straight from
  // disk instead of guessing the loopback port for an HTTP round-trip.
  if (!process.env["NODETOOL_PACKAGE_ASSETS_DIR"]) {
    process.env["NODETOOL_PACKAGE_ASSETS_DIR"] = _packageAssetsRoots[0];
  }
}

const staticFolder = process.env["STATIC_FOLDER"];
const hasStaticApp = Boolean(staticFolder && existsSync(staticFolder));

// ---------------------------------------------------------------------------
// Register route plugins
// ---------------------------------------------------------------------------

const createContext = createContextFactory({
  registry,
  apiOptions,
  pythonBridge,
  getPythonBridgeReady,
  workerManager,
  repointPythonBridge,
  probeWorkerHealth
});

// Model catalogs and other large tRPC listings go out gzipped. Production
// Caddy does not compress, so without this the image picker alone moved
// about 800 KB of JSON.
app.addHook("onSend", async (request, _reply, payload) =>
  request.url.startsWith("/trpc/")
    ? compressTrpcPayload(payload, request.headers["accept-encoding"])
    : payload
);

await app.register(fastifyTRPCPlugin, {
  prefix: "/trpc",
  trpcOptions: {
    router: appRouter,
    createContext,
    // The web client forces all batches to POST (httpBatchLink
    // `methodOverride: "POST"`) so long batched inputs ride in the body instead
    // of the URL, which reverse proxies reject once the query string grows too
    // large (see web/src/trpc/client.ts and issues #3979/#3981). Without this
    // flag the server rejects POST-to-query with 405, leaving panels empty.
    allowMethodOverride: true,
    maxBatchSize: TRPC_MAX_BATCH_SIZE,
    onError({ path, error, req, ctx }) {
      logTrpcRequestError(log, {
        path,
        error,
        requestId: req.id
      });
      traceTrpcRequestError({
        path,
        error,
        requestId: req.id,
        userId: ctx?.userId
      });
    }
  } satisfies FastifyTRPCPluginOptions<AppRouter>["trpcOptions"]
});

await app.register(websocketPlugin, {
  registry,
  pythonBridge,
  apiOptions,
  sdkLiveRunnerRegistry,
  frontendRendererRegistry,
  workerManager,
  enforceAuth,
  getPythonBridgeReady,
  ensurePythonBridge: async () => {
    if (getPythonBridgeReady()) {
      await registerPythonProvidersOnce();
      return;
    }
    log.info(`Lazily starting Python bridge [${startupMs()}]`);
    try {
      await pythonBridge.ensureConnected();
    } catch (err) {
      log.warn(
        `Python bridge lazy start failed [${startupMs()}]`,
        err instanceof Error ? err : new Error(String(err))
      );
      throw err;
    }
    // A worker bridge is connected eagerly on attach; readiness then derives
    // from its live connection state. Only the local bridge does the one-time
    // node-metadata registration below.
    if (!isLocalActive()) {
      log.info(`Worker Python bridge connected [${startupMs()}]`);
      return;
    }
    pythonBridgeReady = true;
    log.info(`Python bridge lazy start completed [${startupMs()}]`);
    const meta = pythonBridge.getNodeMetadata();
    const mergeResult = mergePythonBridgeMetadata(registry, meta);
    log.info(
      `Python bridge connected [${startupMs()}] — ${mergeResult.total} Python nodes (${mergeResult.bridgeOnly} bridge-only, ${mergeResult.alreadyKnown} already registered)`
    );
    pythonBridge
      .getWorkerStatus?.()
      ?.then((status) => {
        log.info(`Python bridge status [${startupMs()}]`, {
          protocol_version: status.protocol_version,
          node_count: status.node_count,
          provider_count: status.provider_count,
          namespaces: status.namespaces,
          transport: status.transport,
          max_frame_size: status.max_frame_size,
          load_error_count: status.load_errors.length
        });
      })
      .catch((err: unknown) => {
        log.warn(
          `Failed to fetch Python bridge status [${startupMs()}]`,
          err instanceof Error ? err : new Error(String(err))
        );
      });
    logPythonBridgeDiagnostics("connected");
    // The run that asked for the bridge may select a Python-only provider.
    await registerPythonProvidersOnce();
    notifyPythonBridgeResourceChanges(pythonBridge, registerPythonProvidersOnce).catch((err) => {
      log.warn(
        "Failed to notify Python bridge resource changes",
        err instanceof Error ? err : new Error(String(err))
      );
    });
  }
});

app.get("/api/server/features", {
  schema: {
    response: {
      200: {
        type: "object", required: ["configured", "features", "capabilities"],
        properties: {
          configured: { type: "boolean" },
          features: { type: "array", items: { type: "string" } },
          capabilities: { type: "array", items: { type: "string" } }
        }
      }
    }
  }
}, async () => {
  const features = packSource.configuredFeatures?.() ?? [];
  return {
    configured: packSource.explicitSelection === true,
    features: features.map((feature) => feature.id),
    capabilities: [...new Set(features.flatMap((feature) => feature.capabilities ?? []))].sort()
  };
});

await app.register(healthRoute, { serverInstance: () => discovery.current });
await app.register(configRoute);
await app.register(syncCapabilitiesRoute);
if (oidcClient) {
  await app.register(oidcAuthRoutes, {
    client: oidcClient,
    loginStateKey: oidcLoginStateKey,
    sessionKey: oidcSessionSigningKey
  });
}
// Anonymous product analytics: validate, then relay or ingest. Auth-exempt.
await app.register(createAnalyticsRoute());

// All HTTP API routes receive apiOptions
const routeOpts = { apiOptions };

await app.register(sdkV1Routes, routeOpts);
await app.register(assetsRoutes, routeOpts);
await app.register(timelineFontRoutes, routeOpts);
await app.register(workflowsRoutes, routeOpts);
await app.register(nodesRoutes, routeOpts);
await app.register(presetRoutes);
await app.register(storageRoutes, routeOpts);
await app.register(transferRoutes, routeOpts);
await app.register(receiveRoutes, routeOpts);
await app.register(openaiRoutes, routeOpts);
await app.register(oauthRoutes, routeOpts);
// MCP OAuth 2.1 AS + well-known discovery routes (docs/mcp-oauth-design.md).
// Self-contained: registers its own content-type parsers on its own
// encapsulated context, so it is unaffected by the raw-buffer parser the
// outer app installs above. 404s every route on its own when the flow is
// unconfigured or NODETOOL_DISABLE_MCP_OAUTH=1 — nothing to gate here.
await app.register(oauthAsRoutes);
await app.register(workspaceRoutes, routeOpts);

// A cloud deployment keeps workspaces in the asset bucket rather than on the
// machine's disk, which it would lose on every replacement. No-op locally.
initWorkspaceStorage();
// A workflow file edited in a project folder is checked against this registry,
// as `update_workflow` checks a graph.
setWorkflowFileNodeRegistry(() => registry);
// The Workspace Explorer has no other way to hear about a file a run wrote:
// workspace files are not database rows.
initWorkspaceChangeEvents();
await app.register(filesRoutes, routeOpts);
await app.register(collectionsRoutes, routeOpts);
await app.register(appRunsRoutes);
await app.register(runSpansRoutes);
  await app.register(applicationsRoutes, routeOpts);
await app.register(publicAppRoutes, { appSessionSigningKey });
await app.register(guestAccessRoutes, { provider: guestSessionProvider });
await app.register(publicSharedWorkflowRoutes);
await app.register(publicSharedStoryboardRoutes, {
  packageAssetsRoots: apiOptions.packageAssetsRoots
});
await app.register(jsScriptsRoutes, routeOpts);
await app.register(timelineAnimationRoutes, routeOpts);
await app.register(timelineAudioBakeRoutes, routeOpts);
await app.register(timelineIsolateSubjectRoutes, routeOpts);
await app.register(timelineTrackObjectRoutes, routeOpts);
await app.register(storyboardsRoutes, routeOpts);
await app.register(gamesRoutes, routeOpts);
await app.register(timelinesRoutes, routeOpts);
await app.register(projectArchiveRoutes, routeOpts);
// PDF/DOCX text extraction for script and screenplay imports. Stores
// nothing and needs no apiOptions.
await app.register(documentsRoutes);
// Art. 20 export and Art. 17 erasure. The subject is always the caller:
// no admin path, no subject id anywhere in the URL or body.
await app.register(accountRoutes, routeOpts);
await app.register(sandboxModulesRoutes);
await app.register(falCreditsRoute);
await app.register(falPricingRoute);
await app.register(falPricingEstimateRoute);
await app.register(kieCreditsRoute);
await app.register(kiePricingRoute);
await app.register(kieWebhookRoute);
// fal callbacks authenticate with signed headers and commit to the durable
// generation inbox before the route acknowledges them.
await app.register(falWebhookRoute);
// AtlasCloud callbacks authenticate with an Ed25519 signature over the raw
// body and hand the finished prediction to the run waiting on it.
await app.register(atlasCloudWebhookRoute);
// Messaging-integration identity routes (`/api/integrations/:provider/*`).
// The plugin registers nothing unless NODETOOL_INTEGRATION_TOKEN is set, so a
// server without it answers 404 on every one of these paths.
await app.register(
  createIntegrationRoutes({ signingKey: delegatedSigningKey, enforceAuth })
);
// Trigger webhook ingestion (`POST /api/webhooks/:token`). Registered here
// because Fastify routes must exist before `app.listen`; the plugin reaches the
// wakeup service and dispatcher started below through module accessors.
if (triggersEnabled()) {
  await app.register(createTriggerWebhookRoute());
}
// The `/mcp` mount is a bare MCP over-HTTP transport (the configuration
// endpoints moved to the tRPC `mcpConfig` router, which stays local-only). In
// production it registers only with NODETOOL_ENABLE_MCP=1, and it binds the
// user the auth hook resolved rather than the local single user.
if (mcpHttpEnabled) {
  app.all("/mcp", async (req, reply) => {
    const protocol = httpsOptions ? "https" : "http";
    const url = `${protocol}://${req.headers.host ?? `127.0.0.1:${port}`}${req.url}`;
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (Array.isArray(value)) {
        for (const item of value) {
          headers.append(key, item);
        }
      } else if (value != null) {
        headers.set(key, value);
      }
    }

    const requestBody =
      req.method === "GET" || req.method === "DELETE"
        ? undefined
        : Buffer.isBuffer(req.body)
          ? req.body
          : isString(req.body)
            ? req.body
            : req.body == null
              ? Buffer.alloc(0)
              : JSON.stringify(req.body);

    // Abort the request when the client goes away before its response is
    // written, so the MCP mount cancels the tool calls it carried.
    const disconnect = new AbortController();
    reply.raw.on("close", () => {
      if (!reply.raw.writableFinished) disconnect.abort();
    });
    const request = new Request(url, {
      method: req.method,
      headers,
      signal: disconnect.signal,
      body: Buffer.isBuffer(requestBody)
        ? new Uint8Array(requestBody)
        : requestBody,
      // `duplex` is required by Node's fetch when streaming bodies but is
      // missing from some `@types/node`/`undici-types` versions of RequestInit.
      ...{ duplex: "half" }
    } as RequestInit);

    // The scope is the user the auth hook resolved for this request. With no
    // user, no scope is passed and mcp-server.ts answers 401 at initialize
    // instead of handing out an anonymous full-access session.
    const response = await handleMcpHttpRequest(request, {
      metadataRoots,
      registry,
      examplesDir: apiOptions.examplesDir,
      frontendRendererRegistry,
      allowLocalFilePaths: isLocalMcpSession({
        isProduction,
        enforceAuth,
        userId: req.userId,
        fromLoopback: isLoopbackAddress(req.ip)
      }),
      agentToolsScope: req.userId
        ? {
            userId: req.userId,
            source: isProduction ? "http-session" : "local-dev-http"
          }
        : undefined,
      unauthorizedChallenge: mcpBearerChallenge()
    });
    if (!response) {
      reply.status(404).send({ error: "Not found" });
      return;
    }

    // `tools/list` is about 46 KB and an `open_app` page about 300 KB of
    // JSON, and nothing in front of the server compresses them.
    const compressed = await compressJsonResponse(
      response,
      req.headers["accept-encoding"]
    );
    reply.status(compressed.status);
    compressed.headers.forEach((value, key) => {
      reply.header(key, value);
    });
    const payload = Buffer.from(await compressed.arrayBuffer());
    reply.send(payload);
  });
} else {
  log.info(
    `MCP over HTTP (/mcp) disabled in production; set ${MCP_ENABLE_FLAG}=1 to enable`
  );
}

log.info(`Routes registered [${startupMs()}]`);

if (hasStaticApp && staticFolder) {
  log.info("Serving static app", { root: staticFolder });

  await app.register(fastifyStatic, {
    root: staticFolder,
    prefix: "/"
  });

  app.get("/", async (_req, reply) => {
    return reply.sendFile("index.html");
  });

  app.get("/apps/index.html", async (_req, reply) => {
    return reply.sendFile("index.html");
  });
}

// Download the built Chrome extension as a zip, for the install helper UI.
app.get("/api/extension/download", async (_req, reply) => {
  try {
    const zip = await zipExtensionDist();
    return reply
      .header("Content-Type", "application/zip")
      .header(
        "Content-Disposition",
        'attachment; filename="nodetool-chrome-extension.zip"'
      )
      .send(zip);
  } catch (err) {
    log.warn(
      `Extension download failed: ${err instanceof Error ? err.message : String(err)}`
    );
    return reply.status(404).send({ detail: "Extension build not found" });
  }
});

// Local-only direct WebSocket hub + 1-click pairing page for the Chrome extension.
if (isExtensionBridgeAvailable()) {
  registerExtensionBridgeRoutes(app);
}

// Log all 404s so we can identify missing routes
app.setNotFoundHandler((req, reply) => {
  const pathname = req.url.split("?")[0] ?? "/";

  if (
    hasStaticApp &&
    req.method === "GET" &&
    !pathname.startsWith("/api") &&
    !pathname.startsWith("/health") &&
    !pathname.startsWith("/ws") &&
    !pathname.startsWith("/v1") &&
    !pathname.startsWith("/.well-known/") &&
    // /oauth/consent is the one /oauth path that IS the SPA — the MCP OAuth
    // consent page (docs/mcp-oauth-design.md). Every other /oauth/* path is
    // an AS API route (authorize/token/register/revoke), and unmatched
    // requests there must 404 rather than get served index.html.
    (pathname === "/oauth/consent" || !pathname.startsWith("/oauth")) &&
    !pathname.startsWith("/trpc") &&
    !pathname.startsWith("/mcp") &&
    !pathname.includes(".")
  ) {
    return reply.sendFile("index.html");
  }

  log.warn(`404 Not Found: ${req.method} ${req.url}`);
  return reply.status(404).send({ detail: "Not found" });
});

// ---------------------------------------------------------------------------
// Start Fastify server immediately, Python bridge connects in background
// ---------------------------------------------------------------------------

localBridgeRef = localBridge;
workerBridgeRef = workerBridge ?? null;
appRef = app;

// Register `preClose` BEFORE `app.listen` so `shuttingDown = true` and
// `cancelPendingRestart()` run immediately at the start of `app.close()`,
// before Fastify drains active HTTP connections (`A1R5-11`).
app.addHook("preClose", async () => {
  teardown.beginShutdown();
});

// Register teardown hook before `app.listen` so both `shutdown()` and
// programmatic `app.close()` execute the mandatory single-writer close order
// through the cohesive teardown coordinator (`A1R5-5`).
app.addHook("onClose", async () => {
  await teardown.run();
});

const proto = tlsEnabled ? "https" : "http";

// Install SIGINT/SIGTERM/SIGUSR2/SIGBREAK handlers BEFORE `app.listen`,
// acquiring `writer.lock`, opening SQLite, forking the search indexer, or
// running seeds so startup-time signals route cleanly through the teardown
// coordinator (`A1R6-3`).
installSignalHandlers();

// Wrap ALL startup initialization through `return app` (including job-cancel
// poller, `app.listen`, TLS redirect listener, `initializeDatabaseAndServices`,
// triggers, and final settings queries) in the teardown coordinator, awaiting
// `teardown.completed` BEFORE rethrowing startup failure so top-level
// `await startServer()` never exits early or leaks background listeners while
// a child writer or redirect server is still live (`A1R6-2`, `A1R7-12`).
try {
  // One poller for the whole process, not one per connection: it re-reads this
  // instance's own running runs so a cancel written on another instance lands
  // here. The registry it consults is process-wide.
  assertWriterLockHealthy("before starting job cancel poller");
  registerStartupStopHandle(startJobCancelPoller(), "job cancel poller");

  await app.listen({ port, host });
  const boundAddress = app.server.address();
  const actualPort =
    boundAddress && typeof boundAddress === "object" ? boundAddress.port : port;
  if (isExtensionBridgeAvailable()) {
    setExtensionBridgePort(actualPort);
  }
  const loopbackBaseUrl = `${proto}://127.0.0.1:${actualPort}`;
  log.info(`Server listening on ${proto}://${host}:${actualPort} [${startupMs()}]`);
  log.info(
    `WebSocket endpoint: ${tlsEnabled ? "wss" : "ws"}://${host}:${actualPort}/ws`
  );

  // HTTP → HTTPS redirect server (when TLS is active), created inside the
  // teardown-protected startup block after the main listener binds (`A1R7-12`).
  if (tlsEnabled) {
    assertWriterLockHealthy("before starting HTTP redirect server");
    const redirectPort = Number(process.env["REDIRECT_PORT"] ?? 80);
    const redirectServer = createHttpServer((req, res) => {
      const reqHost = req.headers.host?.split(":")[0] ?? "localhost";
      const location = `https://${reqHost}:${actualPort}${req.url ?? "/"}`;
      res.statusCode = 301;
      res.setHeader("Location", location);
      res.end();
    });
    redirectServer.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EACCES") {
        log.warn(
          `HTTP redirect server skipped — port ${redirectPort} requires elevated privileges`
        );
      } else {
        log.error("HTTP redirect server error", err);
      }
    });
    registerRedirectServer(redirectServer);
    redirectServer.listen(redirectPort, "0.0.0.0", () => {
      log.info(`HTTP → HTTPS redirect server listening on :${redirectPort}`);
    });
  }

  process.on("exit", removeInstanceOnExit);

  await initializeDatabaseAndServices(actualPort, loopbackBaseUrl);
  // Recheck writer.lock and shutdown state immediately before reporting
  // server readiness (A1R3-7, A1R5-1).
  await assertWriterLockHealthyAsync("before reporting server readiness");
  assertWriterLockHealthy("before reporting server readiness");
  dbReady = true;
  resolveDbReady();

  // Projects from before project folders get folders, document files and their
  // asset bytes moved in. On a local install the user confirms that first
  // (docs/project-folders/migration-ux.md). Every step is idempotent, so a
  // restart mid-way continues where it stopped.
  void startProjectFolderMigration().catch((error: unknown) => {
    log.warn(
      "Project folder migration failed",
      error instanceof Error ? error : new Error(String(error))
    );
  });

  // Persist compiled code once startup finishes, including launches later killed.
  flushCompileCache();

  // ---------------------------------------------------------------------------
  // Triggers — durable wakeup service, dispatcher, and ingestion adapters
  // ---------------------------------------------------------------------------
  //
  // Starting the dispatcher also drains the boot backlog: every unprocessed
  // `trigger_inputs` row a previous process life stored is dispatched now. Set
  // NODETOOL_DISABLE_TRIGGERS=1 to opt this process out.

  assertWriterLockHealthy("before starting trigger services");
  const triggerServices = startTriggerServices({
    registry,
    ...localTriggerOwnership.triggerServiceOptions
  });
  await registerTriggerServices(triggerServices);

  // ---------------------------------------------------------------------------
  // Worker cost guard — reconcile orphaned GPU pods on boot, then reap on a loop
  // ---------------------------------------------------------------------------

  const WORKER_REAPER_INTERVAL_MS = 60_000;

  // A1R8-13: Check shutdown and writer-lock ownership synchronously immediately
  // after `await registerTriggerServices(...)` before kicking off reconcile.
  assertWriterLockHealthy("before starting worker reconcile");
  workerManager
    .reconcile()
    .then((summary) => {
      if (summary.liveCount > 0 || summary.orphans.length > 0) {
        log.info(
          `Worker reconcile: ${summary.liveCount} live, ` +
            `${summary.orphans.length} orphaned, ~$${summary.estimatedCostUsd.toFixed(2)}`
        );
      }
    })
    .catch((reconcileErr) => {
      log.warn(
        "Worker reconcile failed at startup",
        reconcileErr instanceof Error
          ? reconcileErr
          : new Error(String(reconcileErr))
      );
    });

  assertWriterLockHealthy("before starting worker reaper");
  registerStartupStopHandle(
    startReaper(
      {
        manager: workerManager,
        getProfile: (name) => getWorkerProfile(name),
        now: () => Date.now()
      },
      WORKER_REAPER_INTERVAL_MS
    ),
    "worker reaper"
  );

  assertWriterLockHealthy("before starting generation recovery timer");
  const generationRecoveryWorker = createGenerationRecoveryWorker();
  const generationRecoveryTimer = setInterval(() => {
    void generationRecoveryWorker.runOnce().catch((error: unknown) => {
      log.warn(
        "Durable generation recovery failed",
        error instanceof Error ? error : new Error(String(error))
      );
    });
  }, 30_000);
  generationRecoveryTimer.unref?.();
  registerStartupTimer(
    generationRecoveryTimer,
    clearInterval,
    "generation recovery timer"
  );
  void generationRecoveryWorker.runOnce().catch((error: unknown) => {
    log.warn(
      "Durable generation recovery failed at startup",
      error instanceof Error ? error : new Error(String(error))
    );
  });

  // Start the Python bridge eagerly if a worker is available, unless the user
  // chose to start it on first use. Runs that need it start it through
  // `ensurePythonBridge` either way.
  const pythonOnDemand =
    (await getSetting("NODETOOL_PYTHON_ON_DEMAND")) === "true";
  assertWriterLockHealthy("before returning server instance");
  if (pythonBridge.isAvailable() && pythonOnDemand) {
    log.info(
      "Python bridge starts on first use (NODETOOL_PYTHON_ON_DEMAND=true)"
    );
  } else if (pythonBridge.isAvailable()) {
    log.info(`Starting Python bridge eagerly [${startupMs()}]`);
    pythonBridge
      .ensureConnected()
      .then(() => {
        pythonBridgeReady = true;
        log.info(`Python bridge eager start completed [${startupMs()}]`);
        const meta = pythonBridge.getNodeMetadata();
        const mergeResult = mergePythonBridgeMetadata(registry, meta);
        log.info(
          `Python bridge connected [${startupMs()}] — ${mergeResult.total} Python nodes (${mergeResult.bridgeOnly} bridge-only, ${mergeResult.alreadyKnown} already registered)`
        );
        pythonBridge
          .getWorkerStatus?.()
          ?.then((status) => {
            log.info(`Python bridge status [${startupMs()}]`, {
              protocol_version: status.protocol_version,
              node_count: status.node_count,
              provider_count: status.provider_count,
              namespaces: status.namespaces,
              transport: status.transport,
              max_frame_size: status.max_frame_size,
              load_error_count: status.load_errors.length
            });
          })
          .catch((err: unknown) => {
            log.warn(
              `Failed to fetch Python bridge status [${startupMs()}]`,
              err instanceof Error ? err : new Error(String(err))
            );
          });
        logPythonBridgeDiagnostics("connected");
        notifyPythonBridgeResourceChanges(pythonBridge, registerPythonProvidersOnce).catch((err) => {
          log.warn(
            "Failed to notify Python bridge resource changes",
            err instanceof Error ? err : new Error(String(err))
          );
        });
      })
      .catch((err) => {
        log.warn(
          "Python bridge failed to start (Python nodes will not be available)",
          err instanceof Error ? err : new Error(String(err))
        );
      });
  } else {
    const pythonAllowedInProduction =
      process.env["NODETOOL_ALLOW_PYTHON_BRIDGE_IN_PRODUCTION"] === "1";
    log.info(
      isProduction && !pythonAllowedInProduction
        ? "Python bridge disabled in production — Python nodes will not be available; set NODETOOL_ALLOW_PYTHON_BRIDGE_IN_PRODUCTION=1 to enable (the image ships no Python worker: install nodetool-core and point NODETOOL_PYTHON at that interpreter)"
        : "Python not found — Python nodes will not be available"
    );
  }

  return app;
} catch (err) {
  teardown.beginShutdown();
  if (!dbReady) {
    rejectDbReady(err);
  }
  log.error(
    "Server startup failed",
    err instanceof Error ? err : new Error(String(err))
  );
  abortActiveMigration("server startup failed");
  await app.close().catch(() => undefined);
  try {
    await teardown.run();
  } catch {
    // Indexer stop or discovery cleanup failed (e.g. EPERM / EACCES):
    // coordinator keeps discovery, writer.lock, keepalive timer, and
    // child-exit listener alive until confirmed completion (`A1R5-5`, `A1R6-2`, `A1R6-10`).
  }
  // Await confirmed teardown/child exit BEFORE rethrowing startup failure so
  // callers (including top-level `await startServer()`) never exit and release
  // `writer.lock` while a child writer is still alive (`A1R6-2`).
  await teardown.completed;
  throw err;
}
}

// This entry remains the CLI's standalone server. Bundled server.mjs starts
// through @nodetool-ai/server/main, so it must not also run this main block.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) &&
    /[/\\]server\.(?:ts|js)$/.test(fileURLToPath(import.meta.url))) {
  try {
    await startServer();
  } catch (err) {
    console.error("Server startup failed:", err);
    const pendingTeardown = getActiveMainTeardown();
    if (pendingTeardown && isAwaitingTeardownRecovery(pendingTeardown.state)) {
      // Wait for confirmed search-indexer child exit, discovery cleanup, and
      // writer.lock release before exiting (`A1R5-5`, `A1R6-10`, `A1R7-1`).
      await pendingTeardown.completed;
    }
    process.exit(1);
  }
}
