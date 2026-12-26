import { RunTraceLiveDelivery } from "./lib/run-trace-live-delivery.js";
import { subscribeRunTraceUpdates } from "@nodetool-ai/execution";
import { getSetting } from "./settings-registry.js";
import { sharedConfiguredProviderCache } from "./configured-providers.js";
import { packWebSocketMessage, unpackWebSocketMessage } from "./messagepack.js";
import { createLogger, getByteLimitEnv } from "@nodetool-ai/config";
import { getAssetAdapter } from "@nodetool-ai/asset-services/storage";
import { isObjectLike, isString } from "./lib/wire-values.js";
import { onDrain } from "./drain.js";
import {
  subscribeResourceChanges,
  type ResourceChangeSubscriber
} from "./lib/resource-change-fanout.js";
import {
  ensureSharedSystemStatsSampler,
  getSharedSystemStats,
  systemStatsBroadcastEnabled
} from "./system-stats.js";
import { resolveContentUrls } from "./resolve-media-urls.js";
import {
  type NodeExecutor,
  type NodeTypeResolver,
  type NodeValidator
} from "@nodetool-ai/kernel";
import type {
  ChatTurnExecutionHooks,
  ChatTurnSession
} from "./chat-turn-registry.js";
import { Asset } from "@nodetool-ai/models";
import type {
  BaseProvider,
  ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";
import {
  activeModelLoads,
  fetchExternalMedia,
  subscribeModelLoads,
  type ModelLoadUpdate
} from "@nodetool-ai/runtime";
import type { ProjectWorkspaceResolution } from "@nodetool-ai/execution/service";
import { projectFolderWatchers } from "@nodetool-ai/project-services/project-watch";
import type { NodeDescriptor } from "@nodetool-ai/protocol";
import type {
  UnifiedCommandType,
  WebSocketCommandEnvelope,
  WebSocketMode
} from "@nodetool-ai/protocol";
import {
  webSocketCommandEnvelopeSchema,
  commandDataSchemas,
  controlMessageInSchemas,
  outboundControlMessageSchemas,
  processingMessageSchemas,
  type ControlMessageInType
} from "@nodetool-ai/protocol";
import type { NodeMetadata, NodeRegistry } from "@nodetool-ai/node-sdk";
import type { PythonBridge } from "@nodetool-ai/runtime";
import type { HttpApiOptions } from "./http-api.js";
import { retrieveAssetBytes } from "@nodetool-ai/asset-services/asset-paths";
import type { AppSessionScope } from "./lib/app-session-scope.js";
import type {
  FrontendRendererRegistry,
  FrontendRendererToolCall,
  FrontendRendererToolResult
} from "./frontend-renderer-registry.js";
import {
  encodeNativeAudioChunks,
  primaryTextOutputName
} from "./session/asset-autosave.js";
import { externalAssetsAvailable } from "./lib/external-assets.js";
import { attachLocalPaths } from "./lib/local-paths.js";
import {
  buildChatAgentSystemPrompt,
  CHAT_AGENT_SYSTEM_PROMPT,
  focusedUiToolNames,
  normalizeToolCallName,
  RESIDENT_TOOL_NAMES,
  unroutableToolMessage
} from "./session/chat-prompt.js";
import {
  resolveSessionModelInterfaces,
  serverModelInterfaces
} from "./session/model-interfaces.js";
import {
  formatSanitizedError,
  type JsonSafeValue
} from "./session/sanitize.js";
import {
  DirectInferenceHandler,
  entityRefResolver,
  estimateDirectTextSpend,
  resolveEntityReferenceImages
} from "./session/inference.js";

// The pure helpers moved to ./session/*; re-exported here so every existing
// import path keeps working.
export {
  CHAT_AGENT_SYSTEM_PROMPT,
  RESIDENT_TOOL_NAMES,
  buildChatAgentSystemPrompt,
  estimateDirectTextSpend,
  focusedUiToolNames,
  normalizeToolCallName,
  primaryTextOutputName,
  serverModelInterfaces,
  unroutableToolMessage
};
import {
  DEFAULT_RUN_JOB_EXECUTION_OPTIONS,
  JobExecutionManager,
  resolveRunJobExecutionOptions,
  type RunJobExecutionOptions,
  type RunJobRequest,
  type SdkExecutionCapacitySnapshot
} from "./session/job-execution.js";
// The job region moved to ./session/job-execution.ts; its wire types are
// re-exported here so every existing import path keeps working.
export {
  DEFAULT_RUN_JOB_EXECUTION_OPTIONS,
  resolveRunJobExecutionOptions
};
export type {
  RunJobExecutionOptions,
  RunJobRequest,
  SdkExecutionCapacitySnapshot
};
import type { ClientSession } from "./session/client-session.js";
import { ChatTurnHandler } from "./session/chat-turn.js";
import { CommandRouter } from "./session/commands.js";

const log = createLogger("nodetool.websocket.runner");

/** RFC 6455 "service restart" — what a drained connection is closed with. */
const DRAIN_CLOSE_CODE = 1012;
/** How often a draining connection re-checks whether its work has settled. */
const DRAIN_POLL_MS = 250;

/**
 * Largest binary (MsgPack) frame accepted from a client before deserialization.
 * MsgPack can amplify a small payload into a huge in-memory structure, so the
 * raw byte length is bounded up front. Override with the
 * `NODETOOL_WS_MAX_MESSAGE_BYTES` environment variable (value in bytes);
 * default 256 MiB.
 */
const DEFAULT_MAX_WS_MESSAGE_BYTES = 256 * 1024 * 1024;
function getMaxWsMessageBytes(): number {
  return getByteLimitEnv(
    "NODETOOL_WS_MAX_MESSAGE_BYTES",
    DEFAULT_MAX_WS_MESSAGE_BYTES
  );
}

/**
 * Outbound (server→client) frame validation gate. Every message `sendMessage`
 * emits whose `type` matches a known `ProcessingMessage` variant or one of
 * the small set of non-`ProcessingMessage` server frames (`pong`,
 * `rpc_response`, `system_stats`, `resource_change`) is safe-parsed against
 * its Zod schema before it goes on the wire; frames with an unrecognized (or
 * absent) `type` — the ad hoc `{ error, details }` command replies — are left
 * alone, as they always have been.
 *
 * Set `NODETOOL_VALIDATE_OUTBOUND_WS=1` to force validation on, `=0` to force
 * it off. Unset, it defaults to on under `NODE_ENV=test` or Vitest (`VITEST`)
 * and off everywhere else — a server bug that produces a malformed frame
 * should fail the test that exercised it, not corrupt a production
 * connection with a thrown error mid-stream. On failure it throws (the
 * caller — `sendMessage` — is already inside the code path the bug is in, so
 * failing loudly there is what surfaces it to the test).
 */
function shouldValidateOutboundWs(): boolean {
  const override = process.env["NODETOOL_VALIDATE_OUTBOUND_WS"]?.trim();
  if (override === "1" || override === "true") return true;
  if (override === "0" || override === "false") return false;
  return process.env["NODE_ENV"] === "test" || Boolean(process.env["VITEST"]);
}

/**
 * Throws when outbound validation is enabled and `message` carries a `type`
 * this package can validate but fails to conform to its schema. No-op for
 * unrecognized/absent `type` values — see {@link shouldValidateOutboundWs}.
 */
function assertValidOutboundMessage(message: Record<string, unknown>): void {
  if (!shouldValidateOutboundWs()) return;
  const type = isString(message["type"]) ? message["type"] : null;
  if (!type) return;
  const schema =
    processingMessageSchemas[type as keyof typeof processingMessageSchemas] ??
    outboundControlMessageSchemas[
      type as keyof typeof outboundControlMessageSchemas
    ];
  if (!schema) return;
  const parsed = schema.safeParse(message);
  if (!parsed.success) {
    throw new Error(
      `Outbound WebSocket message failed protocol validation (type: "${type}"): ` +
        parsed.error.issues
          .map(
            (issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`
          )
          .join("; ")
    );
  }
}

/**
 * Frames the fanout shares between sessions are frozen. Encode each once and
 * hand every recipient the same bytes.
 */
const encodedSharedFrames = new WeakMap<object, Uint8Array>();
function packSharedFrame(payload: Record<string, unknown>): Uint8Array {
  if (!Object.isFrozen(payload)) return packWebSocketMessage(payload);
  let bytes = encodedSharedFrames.get(payload);
  if (!bytes) {
    bytes = packWebSocketMessage(payload);
    encodedSharedFrames.set(payload, bytes);
  }
  return bytes;
}

export interface WebSocketReceiveFrame {
  type: string;
  bytes?: Uint8Array | null;
  text?: string | null;
}

export interface WebSocketConnection {
  accept(): Promise<void>;
  receive(): Promise<WebSocketReceiveFrame>;
  sendBytes(data: Uint8Array): Promise<void>;
  sendText(data: string): Promise<void>;
  close(code?: number, reason?: string): Promise<void>;
  clientState?: "connected" | "disconnected";
  applicationState?: "connected" | "disconnected";
}

export class ToolBridge {
  private waiters = new Map<
    string,
    {
      resolve: (value: Record<string, unknown>) => void;
      reject: (reason: Error) => void;
      scope?: string;
    }
  >();

  createWaiter(
    toolCallId: string,
    timeoutMs = 300_000,
    scope?: string
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        this.waiters.delete(toolCallId);
      };
      const wrappedResolve = (value: Record<string, unknown>) => {
        cleanup();
        resolve(value);
      };
      const wrappedReject = (reason: Error) => {
        cleanup();
        reject(reason);
      };
      this.waiters.set(toolCallId, {
        resolve: wrappedResolve,
        reject: wrappedReject,
        scope
      });
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (this.waiters.has(toolCallId)) {
            wrappedReject(
              new Error(
                `Tool call ${toolCallId} timed out after ${timeoutMs}ms`
              )
            );
          }
        }, timeoutMs);
      }
    });
  }

  resolveResult(toolCallId: string, payload: Record<string, unknown>): void {
    const waiter = this.waiters.get(toolCallId);
    if (!waiter) return;
    waiter.resolve(payload);
  }

  /** Resolve every waiter in `scope` with the same payload. */
  resolveScope(scope: string, payload: Record<string, unknown>): void {
    for (const waiter of [...this.waiters.values()]) {
      if (waiter.scope === scope) {
        waiter.resolve(payload);
      }
    }
  }

  rejectResult(toolCallId: string, error: Error): void {
    const waiter = this.waiters.get(toolCallId);
    if (!waiter) return;
    waiter.reject(error);
  }

  cancelAll(): void {
    const error = new Error("All pending tool calls cancelled");
    for (const waiter of this.waiters.values()) {
      waiter.reject(error);
    }
    this.waiters.clear();
  }

  cancelScope(scope: string): void {
    const error = new Error(`Pending tool calls cancelled for ${scope}`);
    for (const [id, waiter] of this.waiters) {
      if (waiter.scope === scope) {
        waiter.reject(error);
        this.waiters.delete(id);
      }
    }
  }

  /**
   * Cancel every pending call except those scoped to `scope`. Used on
   * disconnect when a detached chat turn stays alive: its client tool calls
   * survive (the replay re-delivers the `tool_call` frames, so a reconnecting
   * client can still answer them) while everything else is rejected.
   */
  cancelAllExcept(scope: string): void {
    const error = new Error("All pending tool calls cancelled");
    for (const [id, waiter] of this.waiters) {
      if (waiter.scope === scope) continue;
      waiter.reject(error);
      this.waiters.delete(id);
    }
  }
}

export interface WebSocketClientSessionOptions {
  userId?: string;
  authToken?: string;
  /**
   * The app a deployed-app visitor may act on. Absent for every ordinary
   * session, which is what keeps this a narrowing and never a widening.
   */
  appSession?: AppSessionScope | null;
  /** The person joined through a guest link. See {@link ClientSession.guest}. */
  guest?: boolean;
  defaultModel?: string;
  defaultProvider?: string;
  resolveExecutor: (node: {
    id: string;
    type: string;
    [key: string]: unknown;
  }) => NodeExecutor;
  resolveNodeType?: NodeTypeResolver;
  resolveProvider?: (
    providerId: string,
    userId: string
  ) => Promise<BaseProvider>;
  getSystemStats?: () => Record<string, unknown>;
  /**
   * Whether to broadcast `system_stats` to this client. Defaults to off on a
   * server that enforces auth: there the CPU/RAM belong to a shared container
   * the user does not own, so the readout is both wrong for them and a report
   * on someone else's host. Defaults to on for a local install, which is the
   * machine the numbers describe. See `systemStatsBroadcastEnabled`, which
   * also reads the `NODETOOL_SYSTEM_STATS` override.
   */
  systemStatsEnabled?: boolean;
  /**
   * Resolve the folder of the project a run belongs to. Called once when a
   * job or a chat turn starts. A run whose folder is unreachable is refused
   * with the reason this returns.
   */
  workspaceResolver?: (
    projectId: string | null,
    userId: string
  ) => Promise<ProjectWorkspaceResolution>;
  /** Called before a workflow job starts — used to lazily connect the Python bridge. */
  beforeRunJob?: (graph: {
    nodes: ReadonlyArray<NodeDescriptor>;
  }) => Promise<void>;
  /** Resolve node metadata by type — used for auto_save_asset detection. */
  getNodeMetadata?: (nodeType: string) => NodeMetadata | undefined;
  /**
   * Optional pre-flight per-node validator. Forwarded through ExecutionSession to WorkflowRunner so
   * missing required fields and unset model selections abort the run before
   * any actor is spawned. `NodeRegistry.createNodeValidator()` from
   * `@nodetool-ai/node-sdk` produces a compatible callback.
   */
  validateNode?: NodeValidator;
  /**
   * Optional NodeRegistry. When supplied, MCP node tools surfaced to the
   * chat agent (`list_nodes`, `search_nodes`, etc.) read from this registry.
   */
  nodeRegistry?: NodeRegistry;
  /**
   * Python stdio bridge. Required to serve the read-only RPC commands
   * (list_workflows / get_workflow / list_assets / get_asset / list_nodes /
   * get_node) which delegate to the existing tRPC routers; those routers
   * accept the bridge in their context. Plain workflow execution and chat
   * keep working without it.
   */
  pythonBridge?: PythonBridge;
  /** Whether the Python bridge has finished hydrating. Same wiring as the tRPC HTTP context. */
  getPythonBridgeReady?: () => boolean;
  /** API options forwarded into the tRPC context (metadata roots, registry, etc.). */
  apiOptions?: HttpApiOptions;
  /** Registry used to expose this /ws connection as a live browser renderer. */
  frontendRendererRegistry?: FrontendRendererRegistry;
  /** Optional explicit store port for chat turns (defaults to daemon store in local daemon mode). */
  store?: ProcessingContextModelInterfaces;
}


export class WebSocketClientSession implements ClientSession {
  websocket: WebSocketConnection | null = null;
  /** This connection's identity to the watchers of open project folders. */
  private readonly projectClient = Symbol("project-client");
  mode: WebSocketMode = "binary";
  /** Set by `set_local_paths`; off until the client asks. */
  localPaths = false;
  /** Runs whose `run_trace` frames this client asked for. Null: every run. */
  private watchedRunIds: Set<string> | null = null;
  userId: string | null;
  authToken: string | null;
  /**
   * Set when this connection was opened by a visitor to a deployed app's
   * hidden URL. `userId` is then the app's owner, so nothing downstream can
   * tell the two apart on its own — this is what does.
   */
  appSession: AppSessionScope | null;
  readonly guest: boolean;

  /**
   * Assigned once, in the constructor. `readonly` because JobExecutionManager
   * snapshots both by value into its `defaults`, and a later reassignment here
   * would silently leave the manager on the old pair.
   */
  private readonly defaultModel: string;
  private readonly defaultProvider: string;
  readonly resolveExecutor: WebSocketClientSessionOptions["resolveExecutor"];
  readonly resolveNodeType?: WebSocketClientSessionOptions["resolveNodeType"];
  readonly resolveProvider?: WebSocketClientSessionOptions["resolveProvider"];
  private getSystemStats: () => Record<string, unknown>;
  private systemStatsEnabled: boolean;
  readonly workspaceResolver?: WebSocketClientSessionOptions["workspaceResolver"];
  readonly getNodeMetadata?: WebSocketClientSessionOptions["getNodeMetadata"];
  readonly validateNode?: WebSocketClientSessionOptions["validateNode"];
  readonly nodeRegistry?: NodeRegistry;
  readonly pythonBridge?: PythonBridge;
  private frontendRendererRegistry?: FrontendRendererRegistry;
  private frontendRendererId: string | null = null;
  private configuredProvidersCache = sharedConfiguredProviderCache;

  private sendLock: Promise<void> = Promise.resolve();
  /**
   * The job region — run_job through terminal status. It owns `activeJobs`,
   * the concurrency queue and the slot counters; nothing outside it holds a
   * reference to them.
   */
  readonly jobs: JobExecutionManager;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private statsTimer: NodeJS.Timeout | null = null;
  private statsPrimeTimer: NodeJS.Timeout | null = null;
  private modelLoadUnsubscribe: (() => void) | null = null;
  /**
   * Abort controllers for RPC calls that are still waiting on a provider.
   * An RPC has no chat turn to hang off, so a `stop` command and a dropped
   * socket reach an in-flight model call through this set.
   */
  private readonly rpcAborts = new Set<AbortController>();
  /** One-shot model calls: the `inference` stream and the direct-generation RPCs. */
  readonly inference: DirectInferenceHandler;
  private clientToolsManifest: Record<string, Record<string, unknown>> = {};
  private clientToolsManifestReady = false;
  private toolBridge = new ToolBridge();
  /** Separate bridge for connection-level renderer calls; never resolves chat tool_result waiters. */
  private rendererToolBridge = new ToolBridge();
  /** Round-trips permission approvals for gated tool calls. */
  private approvalBridge = new ToolBridge();
  /** This connection's chat turns: state, permissions, and the turn loop. */
  readonly chat: ChatTurnHandler;
  /** The client's command surface: one dispatch table over the wire commands. */
  readonly commands: CommandRouter;
  private observerRegistered = false;
  private unsubscribeRunTrace: (() => void) | null = null;
  private unsubscribeResourceChanges: (() => void) | null = null;
  private runTraceDelivery: RunTraceLiveDelivery | null = null;
  /** Unsubscribe from the process drain, held for the life of the socket. */
  private drainUnsubscribe: (() => void) | null = null;
  /** Set while waiting for this connection's own work to settle mid-drain. */
  private drainTimer: NodeJS.Timeout | null = null;
  /**
   * The detachable session for the chat turn THIS connection is executing.
   * While set (and running), every outbound frame carrying its thread_id is
   * routed through the session: stamped with `chat_seq`, buffered for replay,
   * and delivered to whichever connection is currently attached — which stops
   * being this one if the socket drops mid-turn.
   */
  private chatTurnSession: ChatTurnSession | null = null;
  /**
   * Turns still executing on a previous connection's runner that THIS
   * connection reattached to via `resume_chat`, keyed by thread id. Client
   * frames for them (`tool_result`, approvals, `stop`) are forwarded to the
   * executing runner through the session's hooks.
   */
  private adoptedSessions = new Map<string, ChatTurnSession>();
  /**
   * This connection's identity as a chat-turn delivery target. A stable
   * object so `detach(target)` only clears the session's attachment when it
   * still points at THIS connection — never a newer one that reattached.
   */
  private readonly chatDeliveryTarget = {
    deliver: (message: Record<string, unknown>): Promise<void> =>
      this.sendToSocket(message)
  };
  logError(context: string, error: unknown): void {
    log.error(context, formatSanitizedError(error));
  }

  /**
   * Hooks a resilient chat-turn session carries so a LATER connection that
   * reattaches can route the client's `tool_result` / approvals / `stop`
   * back to this runner — the one whose bridges own the pending waiters.
   */
  private buildChatTurnHooks(): ChatTurnExecutionHooks {
    return {
      resolveToolResult: (toolCallId, payload) =>
        this.toolBridge.resolveResult(toolCallId, payload),
      resolveApproval: (approvalId, payload) =>
        this.approvalBridge.resolveResult(approvalId, payload),
      cancelPendingCalls: (threadId) => {
        this.toolBridge.cancelScope(threadId);
        this.approvalBridge.cancelScope(threadId);
      }
    };
  }

  /** Abort every RPC still waiting on a provider. Idempotent. */
  private cancelRpcCalls(): void {
    for (const abort of this.rpcAborts) abort.abort();
    this.rpcAborts.clear();
  }

  /**
   * Put a controller in {@link rpcAborts} so {@link cancelRpcCalls} — a `stop`
   * command or a dropped socket — reaches the call it belongs to, and hand
   * back the deregistration the caller runs when the call settles.
   */
  private registerAbort(controller: AbortController): () => void {
    this.rpcAborts.add(controller);
    return () => {
      this.rpcAborts.delete(controller);
    };
  }

  sendDetached(message: Record<string, unknown>): void {
    void this.sendMessage(message).catch((err) => {
      this.logError("detached websocket send failed", err);
    });
  }

  requireUserId(): string {
    if (this.userId === null) {
      throw new Error(
        "WebSocketClientSession has no user id: connect() has not run"
      );
    }
    return this.userId;
  }

  constructor(options: WebSocketClientSessionOptions) {
    this.userId = options.userId ?? null;
    this.authToken = options.authToken ?? null;
    this.appSession = options.appSession ?? null;
    this.guest = options.guest ?? false;
    this.defaultModel = options.defaultModel ?? "gpt-oss:20b";
    this.defaultProvider = options.defaultProvider ?? "ollama";
    this.resolveExecutor = options.resolveExecutor;
    this.resolveNodeType = options.resolveNodeType;
    this.resolveProvider = options.resolveProvider;
    this.workspaceResolver = options.workspaceResolver;
    this.getNodeMetadata = options.getNodeMetadata;
    this.validateNode = options.validateNode;
    this.nodeRegistry = options.nodeRegistry;
    this.pythonBridge = options.pythonBridge;
    this.frontendRendererRegistry = options.frontendRendererRegistry;
    if (!options.getSystemStats) ensureSharedSystemStatsSampler();
    this.getSystemStats = options.getSystemStats ?? getSharedSystemStats;
    this.systemStatsEnabled =
      options.systemStatsEnabled ?? systemStatsBroadcastEnabled();
    this.inference = new DirectInferenceHandler(this, {
      defaults: { provider: this.defaultProvider, model: this.defaultModel },
      currentRequestSeq: () => this.chat.currentRequestSeq,
      registerAbort: (controller) => this.registerAbort(controller)
    });
    this.jobs = new JobExecutionManager(this, {
      beforeRunJob: options.beforeRunJob,
      getMaxConcurrentJobs: () => this.getMaxConcurrentJobs(),
      getMaxConcurrentRunsPerWorkflow: () =>
        this.getMaxConcurrentRunsPerWorkflow(),
      defaultMaxConcurrentJobs:
        WebSocketClientSession.DEFAULT_MAX_CONCURRENT_JOBS,
      defaultMaxConcurrentRunsPerWorkflow:
        WebSocketClientSession.DEFAULT_MAX_CONCURRENT_RUNS_PER_WORKFLOW,
      sendToSocket: (message) => this.sendToSocket(message),
      isSocketConnected: () => this.isRendererConnected(),
      defaults: {
        provider: this.defaultProvider,
        model: this.defaultModel
      }
    });
    this.chat = new ChatTurnHandler(this, {
      // A chat-driven workflow run shares the connection's concurrency
      // accounting, so it is registered and released here rather than in a
      // map of chat's own.
      jobs: {
        registerJob: (jobId, active) => this.jobs.registerJob(jobId, active),
        dropJob: (jobId) => this.jobs.dropJob(jobId),
        releaseJob: (jobId) => this.jobs.releaseJob(jobId),
        handleNodeProviderCost: (active, outbound) =>
          this.jobs._handleNodeProviderCost(active, outbound),
        runMeasuredCost: (active) => this.jobs.runMeasuredCost(active)
      },
      toolBridge: this.toolBridge,
      approvalBridge: this.approvalBridge,
      clientTools: () => this.clientToolsManifest,
      authToken: () => this.authToken,
      beforeRunJob: options.beforeRunJob,
      defaults: {
        provider: this.defaultProvider,
        model: this.defaultModel
      },
      hydrateGraph: (graph) => this.jobs.hydrateGraph(graph),
      configuredProviders: (userId) =>
        this.configuredProvidersCache.get(userId),
      entityRefResolver,
      resolveEntityReferenceImages,
      resolveSourceImageBytes: (data, mediaGeneration, userId) =>
        this.resolveSourceImageBytes(data, mediaGeneration, userId),
      resolveReferenceMediaBytes: (data, mediaGeneration, userId) =>
        this.resolveReferenceMediaBytes(data, mediaGeneration, userId),
      store: options.store ?? resolveSessionModelInterfaces(this.userId)
    });
    this.commands = new CommandRouter({
      session: this,
      jobs: this.jobs,
      chat: this.chat,
      inference: this.inference,
      // What a command does to the connection itself: the socket, the wire
      // mode, the RPC abort set, the tool bridges, and the chat-turn session
      // bookkeeping the frame router reads. All host state, reached through
      // this adapter rather than owned by the router.
      host: {
        sendToSocket: (message) => this.sendToSocket(message),
        setMode: (mode) => {
          this.mode = mode;
        },
        setLocalPaths: (enabled) => {
          this.localPaths = enabled;
        },
        watchRunTrace: (runId, enabled) => {
          // The first watch switches this connection from "every run" to
          // "only watched runs". Older clients never send it and keep every frame.
          this.watchedRunIds ??= new Set();
          if (enabled) this.watchedRunIds.add(runId);
          else this.watchedRunIds.delete(runId);
        },
        clearModels: () => this.clearModels(),
        setOpenProject: (projectId) =>
          projectFolderWatchers.setOpenProject(
            this.projectClient,
            this.requireUserId(),
            projectId
          ),
        cancelRpcCalls: () => this.cancelRpcCalls(),
        cancelToolScope: (scope) => {
          this.toolBridge.cancelScope(scope);
          this.approvalBridge.cancelScope(scope);
        },
        chatTurnHooks: () => this.buildChatTurnHooks(),
        chatDeliveryTarget: this.chatDeliveryTarget,
        getChatTurnSession: () => this.chatTurnSession,
        setChatTurnSession: (session) => {
          this.chatTurnSession = session;
        },
        adoptSession: (threadId, session) => {
          this.adoptedSessions.set(threadId, session);
        },
        forgetAdoptedSession: (threadId) => {
          this.adoptedSessions.delete(threadId);
        },
        closeForDrain: () => this.onDraining()
      },
      defaults: {
        provider: this.defaultProvider,
        model: this.defaultModel
      },
      apiOptions: options.apiOptions,
      getPythonBridgeReady: options.getPythonBridgeReady
    });
  }

  isRendererConnected(): boolean {
    return (
      this.websocket !== null &&
      this.websocket.clientState !== "disconnected" &&
      this.websocket.applicationState !== "disconnected"
    );
  }

  isRendererReady(): boolean {
    return this.clientToolsManifestReady;
  }

  getRendererToolManifest(): Record<string, Record<string, unknown>> {
    return Object.fromEntries(
      Object.entries(this.clientToolsManifest).map(([name, manifest]) => [
        name,
        { ...manifest }
      ])
    );
  }

  /** Send a connection-level frontend tool call and await its renderer result. */
  async executeRendererTool(
    rendererId: string,
    call: FrontendRendererToolCall,
    timeoutMs = 300_000
  ): Promise<FrontendRendererToolResult> {
    if (this.frontendRendererId !== rendererId || !this.isRendererConnected()) {
      throw new Error(`Renderer "${rendererId}" is not connected`);
    }
    if (!this.isRendererReady()) {
      throw new Error(`Renderer "${rendererId}" is not ready`);
    }
    if (!this.clientToolsManifest[call.name]) {
      throw new Error(`Tool "${call.name}" is not available in renderer`);
    }
    const resultPromise = this.rendererToolBridge.createWaiter(
      call.tool_call_id,
      timeoutMs
    );
    try {
      await this.sendToSocket({
        type: "renderer_tool_call",
        renderer_id: rendererId,
        tool_call_id: call.tool_call_id,
        name: call.name,
        args: call.args
      });
      if (!this.isRendererConnected()) {
        throw new Error(
          `Renderer "${rendererId}" disconnected during tool call`
        );
      }
    } catch (error) {
      this.rendererToolBridge.rejectResult(
        call.tool_call_id,
        error instanceof Error ? error : new Error(String(error))
      );
    }
    const result = await resultPromise;
    if (result.ok !== true) {
      throw new Error(
        isString(result.error) ? result.error : "Renderer tool failed"
      );
    }
    return {
      renderer_id: rendererId,
      tool_call_id: call.tool_call_id,
      ok: true,
      result: result.result ?? result.content
    };
  }

  async connect(
    websocket: WebSocketConnection,
    userId?: string,
    authToken?: string
  ): Promise<void> {
    if (userId) this.userId = userId;
    if (authToken) this.authToken = authToken;
    this.userId = this.userId ?? "1";

    await websocket.accept();
    this.websocket = websocket;
    // A deployed app's visitor runs as the app's owner. Registering it as a
    // renderer would let the owner's agents route frontend tool calls (and
    // trust the results) to an anonymous visitor's page.
    // A guest's page is no renderer either: no agent works on its behalf.
    if (this.frontendRendererRegistry && !this.appSession && !this.guest) {
      this.frontendRendererId = this.frontendRendererRegistry.register(
        this.userId,
        this
      );
      await this.sendToSocket({
        type: "renderer_registered",
        renderer_id: this.frontendRendererId
      });
    }
    log.info("Client connected", { userId: this.userId });

    this.startHeartbeat();
    this.startStatsBroadcast();
    this.startModelLoadBroadcast();
    this.registerObserver();
    // A connection accepted just before the drain took effect gets the
    // callback immediately, so it closes like any older one.
    this.drainUnsubscribe = onDrain(() => this.onDraining());
  }

  async disconnect(): Promise<void> {
    log.info("Client disconnected");
    this.drainUnsubscribe?.();
    this.drainUnsubscribe = null;
    this.stopDrainTimer();
    this.stopHeartbeat();
    this.stopStatsBroadcast();
    this.stopModelLoadBroadcast();
    this.unregisterObserver();
    if (this.frontendRendererId) {
      this.frontendRendererRegistry?.unregister(this.frontendRendererId);
      this.frontendRendererId = null;
    }
    this.rendererToolBridge.cancelAll();
    // The connection no longer has a project open, so its folder is watched
    // only while another connection has it open.
    projectFolderWatchers.release(this.projectClient);
    // An RPC has no session to detach into and no client left to answer, so
    // it is always cancelled — unlike a resilient chat turn below.
    this.cancelRpcCalls();

    // A resilient chat turn survives the socket: detach it (frames keep
    // buffering in the session for replay) instead of aborting. The session's
    // execution budget bounds its work while detached. Its pending
    // client tool calls stay alive too — replay re-delivers the `tool_call`
    // frames, so a reconnecting client can still answer them. Everything
    // else (a sessionless `inference` turn, other pending calls) is cancelled
    // as before: nobody is left to receive its output.
    const detachedThreadId =
      this.chatTurnSession?.status === "running"
        ? this.chatTurnSession.threadId
        : null;
    if (detachedThreadId) {
      this.chatTurnSession?.detach(this.chatDeliveryTarget);
      this.toolBridge.cancelAllExcept(detachedThreadId);
      this.approvalBridge.cancelAllExcept(detachedThreadId);
    } else {
      this.toolBridge.cancelAll();
      this.approvalBridge.cancelAll();
      this.chat.cancel();
    }
    for (const session of this.adoptedSessions.values()) {
      session.detach(this.chatDeliveryTarget);
    }
    this.adoptedSessions.clear();
    await this.jobs.cancelAll();

    if (this.websocket) {
      try {
        await this.websocket.close();
      } catch (error) {
        this.logError("disconnect websocket.close failed", error);
      }
    }
    this.websocket = null;
  }

  /** A chat turn or a workflow run this connection is still driving. */
  private hasRunningWork(): boolean {
    if (this.chatTurnSession?.status === "running") return true;
    for (const session of this.adoptedSessions.values()) {
      if (session.status === "running") return true;
    }
    return this.jobs.activeJobIds().length > 0;
  }

  /**
   * The process is draining. A connection with nothing in flight is closed at
   * once so the client's own reconnect lands on a machine that is staying; one
   * driving a turn or a run keeps it and closes when that settles, because
   * closing here would only move the work's output nowhere.
   */
  private onDraining(): void {
    if (!this.hasRunningWork()) {
      void this.closeForDrain();
      return;
    }
    if (this.drainTimer) return;
    this.drainTimer = setInterval(() => {
      if (this.hasRunningWork()) return;
      void this.closeForDrain();
    }, DRAIN_POLL_MS);
    this.drainTimer.unref?.();
  }

  /**
   * Close this socket with 1012. The client reconnects on its own and the
   * proxy sends it to a machine whose health check still passes.
   */
  async closeForDrain(): Promise<void> {
    this.stopDrainTimer();
    const websocket = this.websocket;
    if (!websocket) return;
    try {
      await websocket.close(DRAIN_CLOSE_CODE, "Server draining");
    } catch (error) {
      this.logError("drain close failed", error);
    }
  }

  private stopDrainTimer(): void {
    if (this.drainTimer) {
      clearInterval(this.drainTimer);
      this.drainTimer = null;
    }
  }

  private serializeForJson(value: unknown): JsonSafeValue {
    if (value instanceof Uint8Array) return Array.from(value);
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return value.map((v) => this.serializeForJson(v));
    if (isObjectLike(value)) {
      const out: { [key: string]: JsonSafeValue } = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = this.serializeForJson(v);
      }
      return out;
    }
    // SAFETY: bytes, dates, arrays and objects are handled above; what is left
    // is a JSON scalar.
    return value as JsonSafeValue;
  }

  send(message: Record<string, unknown>): Promise<void> {
    return this.sendMessage(message);
  }

  async sendMessage(message: Record<string, unknown>): Promise<void> {
    // Frames belonging to this connection's resilient chat turn go through the
    // session: seq-stamped, buffered for replay, delivered to the attached
    // connection (possibly a later one than this).
    const session = this.chatTurnSession;
    if (
      session &&
      session.status === "running" &&
      isString(message.thread_id) &&
      message.thread_id === session.threadId
    ) {
      session.emit(message);
      await session.whenDeliveryCaughtUp();
      return;
    }
    // Same for a resilient run's frames — including its terminal job_update,
    // which is the one frame a reconnecting client most needs replayed.
    // Adopted sessions are checked too so a `cancel_job` this connection
    // issued against a run owned by another connection still buffers its
    // acknowledgement into that run's session rather than only this socket.
    const jobSession = this.jobs.resolveJobSession(message.job_id);
    if (jobSession && jobSession.status === "running") {
      jobSession.emit(message);
      await jobSession.whenDeliveryCaughtUp();
      return;
    }
    await this.sendToSocket(message);
  }

  async sendToSocket(message: Record<string, unknown>): Promise<void> {
    if (!this.websocket) return;
    if (
      this.websocket.clientState === "disconnected" ||
      this.websocket.applicationState === "disconnected"
    ) {
      return;
    }

    assertValidOutboundMessage(message);

    // Resolve storage keys in content to browser-accessible URLs before
    // sending over the wire.  This keeps DB storage URL-agnostic while
    // delivering ready-to-use URLs to the client.
    if (Array.isArray(message.content)) {
      message = {
        ...message,
        content: await resolveContentUrls(
          message.content as unknown[],
          (message.user_id as string | undefined) ?? this.userId ?? undefined
        )
      };
    }

    // In-process audio/CV chunks carry samples as a native Float32Array,
    // which neither msgpack nor JSON represents. Encode them to base64
    // f32le here — the one and only conversion on the path to the client.
    message = encodeNativeAudioChunks(message);

    // A native client on this machine asked for the files behind media refs.
    if (this.localPaths && this.userId && externalAssetsAvailable(this.userId)) {
      message = await attachLocalPaths(message, this.userId);
    }

    // Snapshot the mode ONCE for this frame. Reading this.mode again after the
    // send-lock await would let a set_mode that lands mid-queue transmit a
    // payload prepared for the other mode (e.g. a binary payload with raw
    // Uint8Arrays JSON.stringify'd into index-keyed garbage).
    const mode = this.mode;
    const payload =
      mode === "text"
        ? (this.serializeForJson(message) as Record<string, unknown>)
        : message;

    const prev = this.sendLock;
    let release!: () => void;
    this.sendLock = new Promise<void>((resolve) => {
      release = resolve;
    });

    await prev;
    try {
      const websocket = this.websocket;
      if (
        !websocket ||
        websocket.clientState === "disconnected" ||
        websocket.applicationState === "disconnected"
      ) {
        return;
      }
      if (mode === "binary") {
        await websocket.sendBytes(packSharedFrame(payload));
      } else {
        await websocket.sendText(JSON.stringify(payload));
      }
    } finally {
      release();
    }
  }

  async receiveMessage(): Promise<Record<string, unknown> | null> {
    if (!this.websocket) {
      throw new Error("WebSocket is not connected");
    }

    const message = await this.websocket.receive();
    if (message.type === "websocket.disconnect") return null;

    if (message.bytes) {
      const maxBytes = getMaxWsMessageBytes();
      if (message.bytes.length > maxBytes) {
        throw new Error(
          `Incoming WebSocket message exceeds maximum size: ` +
            `${message.bytes.length} > ${maxBytes} bytes ` +
            `(set NODETOOL_WS_MAX_MESSAGE_BYTES to raise the limit)`
        );
      }
      return unpackWebSocketMessage<Record<string, unknown>>(message.bytes);
    }
    if (message.text) {
      const maxBytes = getMaxWsMessageBytes();
      const textBytes = Buffer.byteLength(message.text, "utf8");
      if (textBytes > maxBytes) {
        throw new Error(
          `Incoming WebSocket message exceeds maximum size: ` +
            `${textBytes} > ${maxBytes} bytes ` +
            `(set NODETOOL_WS_MAX_MESSAGE_BYTES to raise the limit)`
        );
      }
      return JSON.parse(message.text) as Record<string, unknown>;
    }
    return null;
  }

  /** Default cap when `MAX_CONCURRENT_JOBS` is unset/invalid. */
  private static readonly DEFAULT_MAX_CONCURRENT_JOBS = 4;
  /** Default per-workflow cap when `MAX_CONCURRENT_RUNS_PER_WORKFLOW` is unset/invalid. */
  private static readonly DEFAULT_MAX_CONCURRENT_RUNS_PER_WORKFLOW = 4;
  /** How long a resolved concurrency-setting value is reused before re-reading. */
  private static readonly MAX_CONCURRENT_JOBS_TTL_MS = 5000;
  private maxConcurrentJobsCache: { value: number; at: number } | null = null;
  private maxRunsPerWorkflowCache: { value: number; at: number } | null = null;

  /**
   * Resolve the per-client concurrency cap from settings (>= 1), cached for a
   * few seconds so back-to-back run_job/drainQueue calls don't hit the settings
   * store every time. The setting changes rarely, so a short TTL is fine.
   */
  private async getMaxConcurrentJobs(): Promise<number> {
    const cached = this.maxConcurrentJobsCache;
    const value = await this.resolvePositiveIntSetting(
      "MAX_CONCURRENT_JOBS",
      WebSocketClientSession.DEFAULT_MAX_CONCURRENT_JOBS,
      cached
    );
    this.maxConcurrentJobsCache = value;
    return value.value;
  }

  /**
   * Resolve the per-workflow concurrency cap (>= 1) for runs that opt into
   * concurrency. When this many runs of the same workflow are already in
   * flight, further opted-in runs queue. Cached like {@link getMaxConcurrentJobs}.
   */
  private async getMaxConcurrentRunsPerWorkflow(): Promise<number> {
    const cached = this.maxRunsPerWorkflowCache;
    const value = await this.resolvePositiveIntSetting(
      "MAX_CONCURRENT_RUNS_PER_WORKFLOW",
      WebSocketClientSession.DEFAULT_MAX_CONCURRENT_RUNS_PER_WORKFLOW,
      cached
    );
    this.maxRunsPerWorkflowCache = value;
    return value.value;
  }

  /**
   * Read a positive-integer setting, reusing the cached value while it's still
   * within the TTL. Falls back to `fallback` when the setting is unset/invalid
   * or the settings store is unavailable (e.g. DB not initialized) rather than
   * blocking the run, matching the runner's other best-effort DB access.
   */
  private async resolvePositiveIntSetting(
    key: string,
    fallback: number,
    cached: { value: number; at: number } | null
  ): Promise<{ value: number; at: number }> {
    const now = Date.now();
    if (
      cached &&
      now - cached.at < WebSocketClientSession.MAX_CONCURRENT_JOBS_TTL_MS
    ) {
      return cached;
    }
    let raw: string | null = null;
    try {
      raw = await getSetting(key);
    } catch {
      // Settings store unavailable — fall back to the default.
    }
    const parsed = raw ? Number.parseInt(raw, 10) : NaN;
    const value = Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
    return { value, at: now };
  }

  async clearModels(): Promise<Record<string, unknown>> {
    return {
      message:
        "Model clearing is managed by provider implementations in TS runtime"
    };
  }

  /**
   * Bytes behind one media content block, whatever form the client used to
   * name them: a stored `asset_id`, an `asset://<id>.<ext>` uri written by the
   * `@`-mention picker, an inline `data:` uri, an http(s) url, or a bare
   * base64 `data` field. Returns null when none of them resolves.
   */
  private async resolveMediaRefBytes(
    ref: Record<string, unknown>,
    userId: string
  ): Promise<Uint8Array | null> {
    const assetId = isString(ref.asset_id) ? (ref.asset_id as string) : null;
    if (assetId) {
      const bytes = await this.loadAssetBytes(userId, assetId);
      if (bytes && bytes.length > 0) return bytes;
    }
    const uri = isString(ref.uri) ? (ref.uri as string) : null;
    if (uri) {
      if (uri.startsWith("asset://")) {
        // `@`-mentioned or library-dragged asset: `asset://<id>.<ext>`.
        const withoutScheme = uri.slice("asset://".length);
        const dotIdx = withoutScheme.lastIndexOf(".");
        const mentionedId =
          dotIdx > -1 ? withoutScheme.slice(0, dotIdx) : withoutScheme;
        const bytes = await this.loadAssetBytes(userId, mentionedId);
        if (bytes && bytes.length > 0) return bytes;
      } else if (uri.startsWith("data:")) {
        const commaIdx = uri.indexOf(",");
        if (commaIdx > -1) {
          const b64 = uri.slice(commaIdx + 1);
          try {
            return new Uint8Array(Buffer.from(b64, "base64"));
          } catch {
            /* fall through to the `data` field below */
          }
        }
      } else if (uri.startsWith("http://") || uri.startsWith("https://")) {
        // A chat client picked this uri, so the media-ref egress policy
        // decides — including on every redirect hop, which the predicate
        // this replaced never saw.
        try {
          const resp = await fetchExternalMedia(uri);
          if (resp.ok) {
            return new Uint8Array(await resp.arrayBuffer());
          }
        } catch (err) {
          log.warn("resolveMediaRefBytes: fetch failed", {
            uri,
            error: err instanceof Error ? err.message : String(err)
          });
        }
      }
    }
    const data64 = isString(ref.data) ? (ref.data as string) : null;
    if (data64) {
      try {
        return new Uint8Array(Buffer.from(data64, "base64"));
      } catch {
        /* ignore */
      }
    }
    return null;
  }

  /** One asset's bytes, or null when it is gone or unreadable. */
  private async loadAssetBytes(
    userId: string,
    assetId: string
  ): Promise<Uint8Array | null> {
    if (!assetId) return null;
    try {
      const asset = await Asset.find(userId, assetId);
      if (!asset) return null;
      return await retrieveAssetBytes(
        getAssetAdapter(),
        userId,
        asset.id,
        asset.content_type
      );
    } catch (err) {
      log.warn("loadAssetBytes: asset load failed", {
        assetId,
        error: err instanceof Error ? err.message : String(err)
      });
      return null;
    }
  }

  /** The inner ref record of every `image_url` / `video` block on a message. */
  private mediaRefsOnMessage(
    data: Record<string, unknown>,
    blockType: "image_url" | "video"
  ): Array<Record<string, unknown>> {
    const content = data.content;
    if (!Array.isArray(content)) return [];
    const field = blockType === "image_url" ? "image" : "video";
    const refs: Array<Record<string, unknown>> = [];
    for (const c of content) {
      if (!isObjectLike(c)) continue;
      const block = c as Record<string, unknown>;
      if (block.type !== blockType) continue;
      const ref = block[field];
      refs.push(isObjectLike(ref) ? (ref as Record<string, unknown>) : {});
    }
    return refs;
  }

  /**
   * Resolve the source image bytes for image-edit / image-to-video calls.
   * Searches in priority order:
   *   1. `media_generation.source_asset_id`  → load from Asset storage
   *   2. The first `image_url` content block on the user message
   *      (supports asset_id, http(s) uri, and inline data:base64 payloads)
   * Returns `null` when no usable source image can be found.
   */
  private async resolveSourceImageBytes(
    data: Record<string, unknown>,
    mediaGeneration: Record<string, unknown>,
    userId: string
  ): Promise<Uint8Array | null> {
    const explicitId = isString(mediaGeneration.source_asset_id)
      ? (mediaGeneration.source_asset_id as string)
      : null;
    if (explicitId) {
      const fromAsset = await this.loadAssetBytes(userId, explicitId);
      if (fromAsset && fromAsset.length > 0) return fromAsset;
    }
    for (const ref of this.mediaRefsOnMessage(data, "image_url")) {
      const bytes = await this.resolveMediaRefBytes(ref, userId);
      if (bytes && bytes.length > 0) return bytes;
    }
    return null;
  }

  /**
   * Every reference the user attached, for reference-to-video: *all* the
   * image and video blocks on the message rather than the first one, because
   * the whole point of the mode is that several references describe one shot
   * (a character, a garment, a location). `source_asset_id` joins the images
   * so a surface that names one explicitly still reaches the model. A block
   * whose bytes do not resolve drops rather than failing the turn — the
   * caller refuses only when nothing at all resolved.
   */
  private async resolveReferenceMediaBytes(
    data: Record<string, unknown>,
    mediaGeneration: Record<string, unknown>,
    userId: string
  ): Promise<{ images: Uint8Array[]; videos: Uint8Array[] }> {
    const collect = async (
      blockType: "image_url" | "video"
    ): Promise<Uint8Array[]> => {
      const out: Uint8Array[] = [];
      for (const ref of this.mediaRefsOnMessage(data, blockType)) {
        const bytes = await this.resolveMediaRefBytes(ref, userId);
        if (bytes && bytes.length > 0) out.push(bytes);
      }
      return out;
    };
    const images = await collect("image_url");
    const videos = await collect("video");
    const explicitId = isString(mediaGeneration.source_asset_id)
      ? (mediaGeneration.source_asset_id as string)
      : null;
    if (explicitId) {
      const bytes = await this.loadAssetBytes(userId, explicitId);
      if (bytes && bytes.length > 0) images.unshift(bytes);
    }
    return { images, videos };
  }

  async handleCommand(
    command: WebSocketCommandEnvelope
  ): Promise<Record<string, unknown> | null> {
    return this.commands.handle(
      command.command,
      command.data ?? {},
      command.request_id
    );
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      this.sendMessage({ type: "ping", ts: Date.now() / 1000 }).catch((err) => {
        log.warn("Failed to send heartbeat ping", { error: String(err) });
      });
    }, 25_000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private startStatsBroadcast(): void {
    this.stopStatsBroadcast();
    if (!this.systemStatsEnabled) {
      return;
    }
    const send = () => {
      this.sendMessage({
        type: "system_stats",
        stats: this.getSystemStats()
      }).catch((err) => {
        log.warn("Failed to send system stats", { error: String(err) });
      });
    };
    // Fire an initial sample ~1s after connect so the sampler has a delta to
    // report — then keep emitting on a regular cadence.
    this.statsPrimeTimer = setTimeout(send, 1000);
    this.statsTimer = setInterval(send, 5_000);
  }

  private stopStatsBroadcast(): void {
    if (this.statsPrimeTimer) {
      clearTimeout(this.statsPrimeTimer);
      this.statsPrimeTimer = null;
    }
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
  }

  /**
   * Forward local model loads, so a first run that downloads a model shows the
   * download. Gated like `system_stats`: a load happens on this host, which on
   * a server that enforces auth is shared with other users.
   */
  private startModelLoadBroadcast(): void {
    this.stopModelLoadBroadcast();
    if (!this.systemStatsEnabled) {
      return;
    }
    const send = (update: ModelLoadUpdate) => {
      this.sendMessage({ type: "model_load_progress", ...update }).catch(
        (err) => {
          log.warn("Failed to send model load progress", {
            error: String(err)
          });
        }
      );
    };
    // A client that connects mid-download starts from the current state.
    for (const update of activeModelLoads()) {
      send(update);
    }
    this.modelLoadUnsubscribe = subscribeModelLoads(send);
  }

  private stopModelLoadBroadcast(): void {
    this.modelLoadUnsubscribe?.();
    this.modelLoadUnsubscribe = null;
  }

  private registerObserver(): void {
    if (this.observerRegistered) return;
    // Both feeds are scoped by `this.userId`, which for a deployed app's
    // visitor is the *owner* — so subscribing would stream them the ids,
    // etags and timestamps of every row that user touches, from any tab or
    // agent, for as long as the page is open. The public page has no cache to
    // invalidate anyway: it renders one release and runs it.
    if (this.appSession) return;
    this.runTraceDelivery = new RunTraceLiveDelivery(
      (update) => this.sendMessage({ type: "run_trace", ...update }),
      (error) => this.logError("Run trace delivery failed", error)
    );
    this.unsubscribeRunTrace = subscribeRunTraceUpdates((userId, update) => {
      if (
        !this.appSession &&
        userId === this.userId &&
        (this.watchedRunIds === null || this.watchedRunIds.has(update.run_id))
      ) {
        this.runTraceDelivery?.enqueue(update);
      }
    });
    this.unsubscribeResourceChanges = subscribeResourceChanges(
      this.resourceChangeSubscriber
    );
    this.observerRegistered = true;
  }

  private unregisterObserver(): void {
    if (!this.observerRegistered) return;
    this.unsubscribeRunTrace?.();
    this.unsubscribeRunTrace = null;
    this.runTraceDelivery?.close();
    this.runTraceDelivery = null;
    this.unsubscribeResourceChanges?.();
    this.unsubscribeResourceChanges = null;
    this.observerRegistered = false;
  }

  /**
   * This connection's end of the shared `resource_change` feed. The frame is
   * built once per write in `resource-change-fanout.ts` and shared, so it is
   * sent as is. Owned changes and shared workflow changes are forwarded. Ownerless
   * ones (runtime-internal models) go to every connection.
   */
  private readonly resourceChangeSubscriber: ResourceChangeSubscriber = {
    accepts: (ownerId, recipients) => {
      if (!this.websocket) return false;
      if (ownerId && this.userId && ownerId !== this.userId) {
        return recipients?.has(this.userId) ?? false;
      }
      // An ownerless change is about this server (nodes, providers, models).
      if (!ownerId && this.guest) return false;
      return true;
    },
    deliver: (frame) => {
      this.sendDetached(frame);
    }
  };

  async run(websocket: WebSocketConnection): Promise<void> {
    try {
      await this.connect(
        websocket,
        this.userId ?? undefined,
        this.authToken ?? undefined
      );
      await this.receiveMessages();
    } finally {
      await this.disconnect();
    }
  }

  async receiveMessages(): Promise<void> {
    while (true) {
      let data: Record<string, unknown> | null;
      try {
        data = await this.receiveMessage();
      } catch (err) {
        // A frame that fails to even decode (truncated msgpack, an
        // oversized payload past NODETOOL_WS_MAX_MESSAGE_BYTES, …) must not
        // kill the connection or this loop — it's just one bad frame from a
        // client that may otherwise be mid-job. Reject it and keep reading.
        this.logError("Failed to receive/decode WebSocket frame", err);
        if (
          this.websocket &&
          this.websocket.clientState !== "disconnected" &&
          this.websocket.applicationState !== "disconnected"
        ) {
          await this.sendMessage({
            error: "invalid_frame",
            message: err instanceof Error ? err.message : String(err)
          }).catch((sendErr) => {
            this.logError("Failed to notify client of invalid frame", sendErr);
          });
          continue;
        }
        break;
      }
      if (data === null) break;

      const msgType = isString(data.type) ? data.type : null;
      if (msgType !== null && msgType in controlMessageInSchemas) {
        const schema = controlMessageInSchemas[msgType as ControlMessageInType];
        const parsed = schema.safeParse(data);
        if (!parsed.success) {
          await this.sendMessage({
            error: "invalid_message",
            message:
              `Malformed '${msgType}' frame: ` +
              parsed.error.issues
                .map(
                  (issue) =>
                    `${issue.path.join(".") || "<root>"}: ${issue.message}`
                )
                .join("; ")
          });
          continue;
        }
      }

      // Heartbeats show that the connection is alive, not that the user is
      // working in this editor.
      if (this.frontendRendererId && msgType !== "ping" && msgType !== "pong") {
        this.frontendRendererRegistry?.touch(this.frontendRendererId);
      }

      if (msgType === "client_tools_manifest") {
        const tools = Array.isArray(data.tools) ? data.tools : [];
        this.clientToolsManifest = {};
        for (const tool of tools) {
          if (
            isObjectLike(tool) &&
            isString((tool as Record<string, unknown>).name)
          ) {
            const name = (tool as Record<string, unknown>).name as string;
            this.clientToolsManifest[name] = tool as Record<string, unknown>;
          }
        }
        this.clientToolsManifestReady = true;
        if (this.frontendRendererId) {
          this.frontendRendererRegistry?.markReady(this.frontendRendererId);
        }
        continue;
      }

      if (msgType === "renderer_tool_result") {
        const rendererId = isString(data.renderer_id) ? data.renderer_id : null;
        const toolCallId = isString(data.tool_call_id)
          ? data.tool_call_id
          : null;
        if (
          rendererId &&
          toolCallId &&
          rendererId === this.frontendRendererId
        ) {
          this.frontendRendererRegistry?.touch(rendererId);
          this.rendererToolBridge.resolveResult(toolCallId, data);
        }
        continue;
      }

      if (msgType === "tool_result") {
        const toolCallId = isString(data.tool_call_id)
          ? data.tool_call_id
          : null;
        if (toolCallId) {
          this.chat.resolveToolResult(toolCallId, data);
          // The waiter may live on the runner executing an adopted turn.
          // resolveResult no-ops on unknown ids, so forwarding is safe.
          for (const session of this.adoptedSessions.values()) {
            session.hooks.resolveToolResult(toolCallId, data);
          }
        }
        continue;
      }

      if (msgType === "tool_approval_response") {
        const approvalId = isString(data.approval_id) ? data.approval_id : null;
        if (approvalId) {
          this.approvalBridge.resolveResult(approvalId, data);
          for (const session of this.adoptedSessions.values()) {
            session.hooks.resolveApproval(approvalId, data);
          }
        }
        continue;
      }

      if (msgType === "plan_approval_response") {
        const approvalId = isString(data.approval_id) ? data.approval_id : null;
        if (approvalId) {
          this.approvalBridge.resolveResult(approvalId, data);
          for (const session of this.adoptedSessions.values()) {
            session.hooks.resolveApproval(approvalId, data);
          }
        }
        continue;
      }

      if (msgType === "secret_request_response") {
        const approvalId = isString(data.approval_id) ? data.approval_id : null;
        if (approvalId) {
          this.approvalBridge.resolveResult(approvalId, data);
          for (const session of this.adoptedSessions.values()) {
            session.hooks.resolveApproval(approvalId, data);
          }
        }
        continue;
      }

      if (msgType === "ping") {
        await this.sendMessage({ type: "pong", ts: Date.now() / 1000 });
        continue;
      }

      if (msgType === "pong") {
        continue;
      }

      if (isString(data.command)) {
        const envelopeParsed = webSocketCommandEnvelopeSchema.safeParse(data);
        if (!envelopeParsed.success) {
          await this.sendMessage({
            error: "invalid_command",
            details:
              "Malformed command envelope: " +
              envelopeParsed.error.issues
                .map(
                  (issue) =>
                    `${issue.path.join(".") || "<root>"}: ${issue.message}`
                )
                .join("; ")
          });
          continue;
        }
        // Commands this build doesn't recognize fall through to
        // handleCommand's own `{ error: "Unknown command" }` reply below —
        // only known commands get their `data` payload schema-checked here.
        const dataSchema =
          commandDataSchemas[envelopeParsed.data.command as UnifiedCommandType];
        if (dataSchema) {
          const dataParsed = dataSchema.safeParse(
            envelopeParsed.data.data ?? {}
          );
          if (!dataParsed.success) {
            await this.sendMessage({
              error: "invalid_command",
              details:
                `Malformed '${envelopeParsed.data.command}' data: ` +
                dataParsed.error.issues
                  .map(
                    (issue) =>
                      `${issue.path.join(".") || "<root>"}: ${issue.message}`
                  )
                  .join("; ")
            });
            continue;
          }
        }
        try {
          // The envelope Zod-parsed above is the same frame — its schema
          // passes every key through, so nothing was dropped.
          // SAFETY: the schema types `command` as a bare string on purpose;
          // `handleCommand`'s switch answers `{ error: "Unknown command" }`
          // for anything this build does not implement.
          const response = await this.handleCommand({
            ...envelopeParsed.data,
            command: envelopeParsed.data.command as UnifiedCommandType,
            data: envelopeParsed.data.data ?? {},
            // MessagePack clients encode an absent request_id as nil; the
            // envelope declares it optional, not nullable.
            request_id: envelopeParsed.data.request_id ?? undefined
          });
          // RPC commands send their `rpc_response` frame inline (in runRpc)
          // and return null so we don't send a stray legacy reply.
          if (response) await this.sendMessage(response);
        } catch (err) {
          this.logError("invalid_command handling failed", err);
          await this.sendMessage({
            error: "invalid_command",
            details: err instanceof Error ? err.message : String(err)
          });
        }
        continue;
      }

      await this.sendMessage({
        error: "invalid_message",
        message:
          "All messages must include a 'command' field. Use 'chat_message' command for chat."
      });
    }
    // A detached `generate_media` still answers before the connection is torn
    // down, as it did when it held this loop.
    await this.commands.settled();
  }
}
