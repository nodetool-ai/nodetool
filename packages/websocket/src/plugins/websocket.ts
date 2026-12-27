import { createMissingPackError } from "@nodetool-ai/node-catalog";
import { findMissingPacks } from "@nodetool-ai/execution";
import { MissingPackError } from "@nodetool-ai/protocol";
import type { FastifyPluginAsync } from "fastify";
import { createLogger } from "@nodetool-ai/config";
import { WsAdapter } from "../ws-adapter.js";
import { WebSocketClientSession } from "../websocket-client-session.js";
import { createGraphNodeTypeResolver, type NodeRegistry } from "@nodetool-ai/node-sdk";
import type { PythonBridge } from "@nodetool-ai/runtime";
import { isPythonNodeType, missingRuntimePackageError } from "@nodetool-ai/protocol";
import {
  PythonNodeExecutor,
  getProvider,
  listRegisteredProviderIds,
  recordRunTraceSecret
} from "@nodetool-ai/runtime";
import type { WorkerManager } from "@nodetool-ai/compute";
import { getSecret as getStoredSecret, Workflow } from "@nodetool-ai/models";
import type { HttpApiOptions } from "../http-api.js";
import { resolveProjectWorkspace } from "../lib/workflow-workspace.js";
import { packWebSocketMessage } from "../messagepack.js";
import type { SdkLiveRunnerRegistry } from "../sdk/sdk-live-runner-registry.js";
import {
  WAN2GP_DOWNLOAD_PREFIX,
  runTransformersJsModelDownload,
  runWan2GPModelDownload,
  type ModelDownloadProgress
} from "../model-download-runtime.js";
import type { FrontendRendererRegistry } from "../frontend-renderer-registry.js";
import { runNeedsPythonBridge } from "../python-bridge-gate.js";
import {
  ACCOUNT_DISABLED_CLOSE_CODE,
  trackUserSocket
} from "../lib/user-directory.js";
import {
  SESSION_REVOKED_CLOSE_CODE,
  trackNativeSessionSocket
} from "../oauth/native-session.js";
import { isAdmin } from "../lib/admin.js";
import { isCloudProfile } from "../lib/cloud-profile.js";

const log = createLogger("nodetool.websocket.ws");

export interface WebSocketPluginOptions {
  registry: NodeRegistry;
  /**
   * Stable Python bridge reference. A SwappableBridge whose target follows an
   * attached worker, so a worker attached mid-connection automatically reroutes
   * execution and downloads to it — no live re-read needed.
   */
  pythonBridge: PythonBridge;
  getPythonBridgeReady: () => boolean;
  ensurePythonBridge: () => Promise<void>;
  /** Forwarded to the runner for read-only RPC commands (list_workflows, …). */
  apiOptions: HttpApiOptions;
  sdkLiveRunnerRegistry?: SdkLiveRunnerRegistry;
  /** Registry of browser renderers attached to the normal /ws connection. */
  frontendRendererRegistry?: FrontendRendererRegistry;
  /**
   * Worker provisioning orchestrator. Present when the server is wired with a
   * worker subsystem; enables `scope: "worker"` model downloads on /ws/download.
   */
  workerManager?: WorkerManager;
  /** True on multi-user servers where authentication is enforced (Supabase/OIDC). */
  enforceAuth?: boolean;
}

async function resolveProvider(providerId: string, userId: string) {
  return getProvider(providerId.toLowerCase(), async (key) => {
    const value = await getStoredSecret(key, userId);
    recordRunTraceSecret(value);
    return value ?? undefined;
  }, userId);
}

function isProductionEnv(): boolean {
  return (process.env["NODETOOL_ENV"] ?? "").toLowerCase() === "production";
}

/**
 * Drive a download that runs outside the HF download manager to completion,
 * forwarding progress to the connected websocket in the manager's shape:
 * Transformers.js by default, or the runner passed in (Wan2GP's downloader).
 * The runners sum per-file progress so the UI's aggregate bar tracks it.
 */
interface WsSendable {
  send: (data: string) => void;
}

async function handleTjsDownload(
  socket: WsSendable,
  repoId: string,
  modelType: string,
  aborts: Map<string, AbortController>,
  run: (
    repoId: string,
    modelType: string,
    signal: AbortSignal,
    onProgress: ModelDownloadProgress
  ) => Promise<void> = runTransformersJsModelDownload
): Promise<void> {
  const previous = aborts.get(repoId);
  if (previous) {
    previous.abort();
  }
  const abort = new AbortController();
  aborts.set(repoId, abort);
  try {
    await run(
      repoId,
      modelType,
      abort.signal,
      (update) => {
        try {
          socket.send(JSON.stringify(update));
        } catch {
          /* socket gone */
        }
      }
    );
  } finally {
    if (aborts.get(repoId) === abort) {
      aborts.delete(repoId);
    }
  }
}

const websocketPlugin: FastifyPluginAsync<WebSocketPluginOptions> = async (
  app,
  opts
) => {
  const {
    registry,
    pythonBridge,
    getPythonBridgeReady,
    ensurePythonBridge,
    apiOptions,
    sdkLiveRunnerRegistry,
    frontendRendererRegistry,
    workerManager,
    enforceAuth = false
  } = opts;
  const graphNodeTypeResolver = createGraphNodeTypeResolver(registry);

  // Main workflow/chat WebSocket
  app.get("/ws", { websocket: true }, (socket, req) => {
    socket.on("error", (error: Error) => {
      log.error("WebSocket client error", error);
    });
    const runner = new WebSocketClientSession({
      userId: req.userId ?? "1",
      authToken: req.authToken ?? undefined,
      // Set only for a visitor to a deployed app's hidden URL. `userId` above
      // is the app's owner in that case, so this is the only thing telling
      // the runner it is not talking to them.
      appSession: req.appSession,
      guest: req.authKind === "guest",
      beforeRunJob: async (graph) => {
        const missing = await findMissingPacks(graph, registry, { loadWorkflow: (id) => Workflow.find(req.userId ?? "1", id) });
        if (missing) { throw new MissingPackError(missing); }
        const needsBridge = runNeedsPythonBridge(graph.nodes, {
          bridgeReady: getPythonBridgeReady(),
          bridgeAvailable: pythonBridge.isAvailable(),
          isPythonNodeType: (type) => {
            const availability = registry.availability(type);
            return availability === "python" || (availability === "unknown" && isPythonNodeType(type));
          },
          providerIds: listRegisteredProviderIds
        });
        if (needsBridge) {
          await ensurePythonBridge();
        }
      },
      resolveExecutor: (node) => {
        if (registry.has(node.type)) {
          return registry.resolve(node);
        }
        const catalogEntry = registry.catalogEntry(node.type);
        if (catalogEntry && registry.availability(node.type) === "catalog") {
          throw createMissingPackError(catalogEntry.pack, [node.type]);
        }
        if (!getPythonBridgeReady() && isPythonNodeType(node.type)) {
          throw missingRuntimePackageError("Python worker", "python");
        }
        // The bridge is the swappable reference: an attached worker becomes its
        // target, so Python nodes run on the worker even if this connection
        // predates the attach.
        if (getPythonBridgeReady() && pythonBridge.hasNodeType(node.type)) {
          const meta = pythonBridge
            .getNodeMetadata()
            .find((n) => n.node_type === node.type);
          const nodeRec = node;
          const props = (nodeRec.properties ?? nodeRec.data ?? {}) as Record<
            string,
            unknown
          >;
          return new PythonNodeExecutor(
            pythonBridge,
            node.type,
            props,
            Object.fromEntries(
              (meta?.outputs ?? []).map((o) => [o.name, o.type.type])
            ),
            meta?.required_settings ?? [],
            node.id,
            meta?.requires_vram_gb
          );
        }
        if (registry.availability(node.type) === "python") {
          const stderrSummary = (
            pythonBridge
          ).getRecentStderrSummary?.() ?? null;
          const loadErrors = (
            pythonBridge
          ).getLoadErrors?.() ?? [];
          const matchingLoadError = loadErrors.find((entry) => {
            if (entry.module.includes(node.type)) return true;
            const suffix = entry.module.split(".").slice(2).join(".");
            // An empty suffix makes startsWith("") match every node type,
            // blaming an unrelated import failure. Require a non-empty prefix.
            return suffix.length > 0 && node.type.startsWith(suffix);
          });
          if (!getPythonBridgeReady()) { throw missingRuntimePackageError("Python worker", "python"); }
          throw new Error(
            getPythonBridgeReady()
              ? `Python node "${node.type}" cannot execute: it is declared in metadata but was not loaded by the Python worker.${matchingLoadError ? ` Load error: ${matchingLoadError.module}: ${matchingLoadError.error}.` : stderrSummary ? ` Recent Python worker stderr: ${stderrSummary}` : " Check Python worker status/load errors for import failures."}`
              : `Python node "${node.type}" cannot execute: Python worker is not connected.${stderrSummary ? ` Recent Python worker stderr: ${stderrSummary}` : ""}`
          );
        }
        return registry.resolve(node);
      },
      resolveNodeType: graphNodeTypeResolver,
      resolveProvider,
      workspaceResolver: resolveProjectWorkspace,
      getNodeMetadata: (nodeType) => registry.getMetadata(nodeType),
      validateNode: registry.createNodeValidator(),
      nodeRegistry: registry,
      pythonBridge,
      getPythonBridgeReady,
      apiOptions,
      frontendRendererRegistry
    });
    // An app visitor's socket is not an SDK execution target for its owner,
    // and a guest runs nothing.
    const runnerTargetId = req.appSession || req.authKind === "guest"
      ? undefined
      : sdkLiveRunnerRegistry?.register(req.userId ?? "1", runner.jobs);
    if (runnerTargetId) {
      try {
        socket.send(
          packWebSocketMessage({
            type: "sdk_execution_target",
            runner_id: runnerTargetId
          })
        );
      } catch {
        sdkLiveRunnerRegistry?.unregister(runnerTargetId);
        return;
      }
    }
    const untrackSocket = req.userId
      ? trackUserSocket(req.userId, () => {
          socket.close(ACCOUNT_DISABLED_CLOSE_CODE, "account_disabled");
        })
      : () => {};
    socket.on("close", untrackSocket);
    // A socket opened with a native device session closes when that session
    // ends, here at once or within one sweep when it ends elsewhere.
    // It also closes when the token that opened it expires.
    if (req.nativeSessionId && req.authToken && req.nativeTokenExpiresAt !== null) {
      socket.on(
        "close",
        trackNativeSessionSocket(req.nativeSessionId, req.authToken, req.nativeTokenExpiresAt, () => {
          socket.close(SESSION_REVOKED_CLOSE_CODE, "session_revoked");
        })
      );
    }
    log.info("WebSocket client connected");
    void runner
      .run(new WsAdapter(socket))
      .catch((error) => {
        log.error(
          "Runner crashed",
          error instanceof Error ? error : new Error(String(error))
        );
      })
      .finally(() => {
        if (runnerTargetId)
          sdkLiveRunnerRegistry?.unregister(runnerTargetId);
      });
  });

  // Download WebSocket endpoint — disabled in production and on the cloud
  // profile, and restricted to admins on auth-enforced multi-user servers.
  app.get(
    "/ws/download",
    {
      websocket: true,
      preHandler: async (req, reply) => {
        if (isProductionEnv() || isCloudProfile()) {
          reply.code(404).send({ error: "Not found" });
          return reply;
        }
        if (req.appSession || req.authKind === "guest") {
          reply.code(403).send({ error: "Forbidden" });
          return reply;
        }
        if (enforceAuth && !req.userId) {
          reply.code(401).send({ error: "Unauthorized" });
          return reply;
        }
        const userId = req.userId ?? "1";
        if (!(await isAdmin(userId))) {
          reply.code(403).send({ error: "Admin access required" });
          return reply;
        }
      }
    },
    (socket, req) => {
      socket.on("error", (error: Error) => {
        log.error("Download WebSocket error", error);
      });
      const untrackDownloadSocket = req.userId
        ? trackUserSocket(req.userId, () => {
            socket.close(ACCOUNT_DISABLED_CLOSE_CODE, "account_disabled");
          })
        : () => {};
      socket.on("close", untrackDownloadSocket);
      if (req.nativeSessionId && req.authToken && req.nativeTokenExpiresAt !== null) {
        socket.on(
          "close",
          trackNativeSessionSocket(req.nativeSessionId, req.authToken, req.nativeTokenExpiresAt, () => {
            socket.close(SESSION_REVOKED_CLOSE_CODE, "session_revoked");
          })
        );
      }
      log.info("Download WebSocket client connected");

      // TJS downloads are bookkept here so cancel or disconnect can abort them.
      const tjsAborts = new Map<string, AbortController>();
      // In-flight worker-scoped downloads, keyed by the same composite id
      // the web uses for cancel (`path ? repo/path : repo`), so a
      // cancel_download can be routed to the bridge instead of the local
      // download manager.
      const workerDownloads = new Set<string>();

      socket.on("close", () => {
        for (const abort of tjsAborts.values()) {
          abort.abort();
        }
        tjsAborts.clear();
      });

      const hfModulePromise = import("@nodetool-ai/huggingface");
      hfModulePromise.catch((err: unknown) => {
        log.error(
          "Failed to load @nodetool-ai/huggingface",
          err instanceof Error ? err : new Error(String(err))
        );
        try {
          socket.send(
            JSON.stringify({
              status: "error",
              error: "Download module unavailable"
            })
          );
          socket.close();
        } catch {
          /* socket already gone */
        }
      });

      socket.on("message", async (raw: Buffer | ArrayBuffer | Buffer[]) => {
        try {
          const { getDownloadManager, resolveHfHubAccess } = await hfModulePromise;
          const msg = JSON.parse(raw.toString());
          if (msg.command === "start_download") {
            const repoId: string = msg.repo_id ?? "";
            const modelType: string | null = msg.model_type ?? null;
            if (msg.scope === "worker") {
              const { relayWorkerDownload } = await import(
                "../models-api.js"
              );
              const downloadId = msg.path
                ? `${repoId}/${msg.path}`
                : repoId;
              workerDownloads.add(downloadId);
              try {
                await relayWorkerDownload(
                  socket,
                  pythonBridge,
                  workerManager,
                  msg,
                  downloadId,
                  req.userId ?? "1"
                );
              } finally {
                workerDownloads.delete(downloadId);
              }
              return;
            }
            if (modelType && modelType.startsWith("tjs.")) {
              const { endpoint } = await resolveHfHubAccess(
                (key) => getStoredSecret(key, req.userId ?? "1"),
                "download"
              );
              await handleTjsDownload(
                socket,
                repoId,
                modelType,
                tjsAborts,
                (repo, type, signal, onProgress) =>
                  runTransformersJsModelDownload(repo, type, signal, onProgress, endpoint)
              );
              return;
            }
            if (modelType && modelType.startsWith(WAN2GP_DOWNLOAD_PREFIX)) {
              await handleTjsDownload(socket, repoId, modelType, tjsAborts, runWan2GPModelDownload);
              return;
            }
            const userId = req.userId ?? "1";
            const manager = await getDownloadManager(userId);
            // The token and mirror saved in Settings live in the secret
            // store, so resolve them per user. Server credentials go only
            // to the operator endpoint.
            const access = await resolveHfHubAccess(
              (key) => getStoredSecret(key, userId),
              "download"
            );
            await manager.startDownload(repoId, {
              path: msg.path ?? null,
              token: access.token ?? false,
              endpoint: access.endpoint,
              allowPatterns: msg.allow_patterns ?? null,
              ignorePatterns: msg.ignore_patterns ?? null,
              // No client-chosen cache_dir: the Model Manager, the
              // download badges and every loader read only the shared
              // hub cache, so a download elsewhere was invisible.
              modelType,
              onProgress: (update) => {
                try {
                  socket.send(JSON.stringify(update));
                } catch {
                  /* gone */
                }
              }
            });
          } else if (msg.command === "cancel_download") {
            const id: string = msg.repo_id ?? msg.id ?? "";
            const tjsAbort = tjsAborts.get(id);
            if (tjsAbort) {
              tjsAbort.abort();
              tjsAborts.delete(id);
              return;
            }
            if (workerDownloads.has(id)) {
              // Worker-scoped download: signal cancel over the bridge so the
              // remote worker stops (the relay's downloadModel promise then
              // settles with a cancelled terminal frame and is cleaned up).
              pythonBridge?.cancelModelDownload(id);
              return;
            }
            const manager = await getDownloadManager(req.userId ?? "1");
            manager.cancelDownload(id);
          }
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          try {
            socket.send(JSON.stringify({ status: "error", error }));
          } catch {
            /* gone */
          }
        }
      });
    }
  );
};

export default websocketPlugin;
