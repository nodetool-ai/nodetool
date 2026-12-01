import { context, ROOT_CONTEXT } from "@opentelemetry/api";
import { createLogger } from "@nodetool-ai/config";
import {
  invocationBelongsToApplication,
  deriveGenerationStatus,
  Prediction
} from "@nodetool-ai/models";
import type { AceStepSetupResult, RpcErrorPayload, WebSocketMode } from "@nodetool-ai/protocol";
import {
  aceStepDownloadModelsDataSchema,
  generateMediaDataSchema,
  musicGenerationRequestSchema
} from "@nodetool-ai/protocol";
import { isSdkV1RetryableError } from "@nodetool-ai/protocol/api-schemas/sdk-v1.js";

import {
  chatTurnRegistry,
  type ChatTurnExecutionHooks,
  type ChatTurnSession
} from "../chat-turn-registry.js";
import { cancelGenerationForUser } from "@nodetool-ai/agents";
import { isDraining } from "../drain.js";
import { isAppSessionCommandAllowed } from "../lib/app-session-scope.js";
import { isAdmin } from "../lib/admin.js";
import { aceStepSetupService } from "../acestep-setup.js";
import {
  isFiniteNumber,
  isNonEmptyString,
  isNumber,
  isObjectLike,
  isRecord,
  isString
} from "../lib/wire-values.js";
import { createCallerFactory } from "../trpc/index.js";
import { externalAssetsAvailable } from "../lib/external-assets.js";
import { appRouter } from "../trpc/router.js";
import type { HttpApiOptions } from "../http-api.js";
import type { JobRunExecutionHooks } from "../job-run-registry.js";
import type { ChatTurnHandler } from "./chat-turn.js";
import type { ClientSession } from "./client-session.js";
import {
  AceStepProvider,
  withSpan,
  type AceStepResolution,
  type MessageContent
} from "@nodetool-ai/runtime";
import type {
  DirectInferenceHandler,
  DirectMediaSourceContext,
  DirectTextContent
} from "./inference.js";
import type { RunJobRequest } from "./job-execution.js";

const log = createLogger("nodetool.websocket.runner");
const referenceMediaDataSchema = generateMediaDataSchema.pick({
  audio_asset_id: true,
  person_consent: true,
  preset_ids: true,
  timeline_context: true,
  capability: true,
  reference_asset_ids: true,
  entity_ids: true,
  reference_images: true,
  reference_videos: true,
  use_reference_video_audio: true
});

const PUBLIC_GENERATION_STATUSES = new Set([
  "pending",
  "running",
  "recovering",
  "completed",
  "failed",
  "cancelled",
  "needs_attention",
  "interrupted"
]);

function publicGenerationStatus(row: Prediction): string {
  if (row.status === "interrupted") return "interrupted";
  if (row.lifecycle_owner !== "durable") {
    return PUBLIC_GENERATION_STATUSES.has(row.status) ? row.status : "pending";
  }
  return deriveGenerationStatus(row);
}

function lifecycleError(row: Prediction, key: string): string | null {
  const value = row.metadata?.[key];
  return isString(value) ? value : null;
}

function durableLifecycleFields(row: Prediction): Record<string, unknown> {
  if (row.lifecycle_owner !== "durable") return {};
  return {
    submission_status: row.submission_status,
    provider_status: row.provider_status,
    output_status: row.output_status,
    attachment_status: row.attachment_status,
    submission_error: lifecycleError(row, "submission_error"),
    provider_error: lifecycleError(row, "provider_error"),
    output_error: lifecycleError(row, "output_error"),
    attachment_error: lifecycleError(row, "attachment_error")
  };
}

/** Highest `job_seq` a resubscribing client claims to already hold. */
function resumeLastSeq(data: Record<string, unknown>): number {
  const raw = data["last_seq"];
  return isFiniteNumber(raw) && raw > 0 ? raw : 0;
}

/** Where a chat-turn session delivers its frames. */
interface ChatTurnDeliveryTarget {
  deliver(message: Record<string, unknown>): Promise<void>;
}

/**
 * The connection-level operations a command performs that belong to the host,
 * not to a domain class: the raw socket, the wire mode, the RPC abort set, the
 * tool bridges, and the chat-turn session bookkeeping the frame router reads.
 * The host passes an adapter over its own fields; nothing here is state the
 * router owns.
 */
export interface CommandRouterHost {
  /**
   * Raw send, bypassing the chat-session routing `ClientSession.send` applies.
   * `list_chat_turns` and `resume_chat` announce a session's own frames, so
   * they must not be stamped into it.
   */
  sendToSocket(message: Record<string, unknown>): Promise<void>;
  /** `set_mode` — the host owns the serialization mode. */
  setMode(mode: WebSocketMode): void;
  /** `set_local_paths` — the host owns whether frames carry local paths. */
  setLocalPaths(enabled: boolean): void;
  /** `clear_models` — the host's answer, unchanged by the move. */
  clearModels(): Promise<Record<string, unknown>>;
  /**
   * `set_open_project` — the project this connection has open, or null for
   * none. The host watches the folder of an open project.
   */
  setOpenProject(projectId: string | null): Promise<void>;
  /** Abort every RPC still waiting on a provider (the host's `rpcAborts`). */
  cancelRpcCalls(): void;
  /** Cancel the tool and approval waiters scoped to a thread or job id. */
  cancelToolScope(scope: string): void;
  /** Hooks a new chat-turn session carries so a later connection can route to this one. */
  chatTurnHooks(): ChatTurnExecutionHooks;
  /** This connection's identity as a chat-turn delivery target. */
  readonly chatDeliveryTarget: ChatTurnDeliveryTarget;
  /** The chat-turn session THIS connection is executing, if any. */
  getChatTurnSession(): ChatTurnSession | null;
  setChatTurnSession(session: ChatTurnSession | null): void;
  /** Turns executing elsewhere that this connection reattached to, by thread id. */
  adoptSession(threadId: string, session: ChatTurnSession): void;
  forgetAdoptedSession(threadId: string): void;
  /** Close this socket with 1012 as soon as its own work has settled (drain). */
  closeForDrain(): void;
}

/**
 * What the command surface needs from the job region. The host passes its
 * `JobExecutionManager`, which implements all of it.
 */
export interface CommandRouterJobs {
  runJob(req: RunJobRequest): Promise<void>;
  reconnectJob(
    jobId: string,
    workflowId?: string,
    lastSeq?: number
  ): Promise<void>;
  cancelJob(
    jobId: string,
    workflowId?: string
  ): Promise<Record<string, unknown>>;
  getStatus(jobId?: string): Record<string, unknown>;
  resolveJobControl(
    jobId: string
  ): { hooks: JobRunExecutionHooks; workflowId: string | null } | null;
  /** `stop` for one run — here, through its session, or through its row. */
  stopJob(jobId: string): Promise<void>;
  /** Ids of the runs in flight on this connection. Logged by `stream_input`. */
  activeJobIds(): string[];
}

export interface CommandRouterDeps {
  session: ClientSession;
  jobs: CommandRouterJobs;
  chat: ChatTurnHandler;
  inference: DirectInferenceHandler;
  host: CommandRouterHost;
  /** Provider and model a direct-generation command falls back to. */
  defaults: { provider: string; model: string };
  /** Needed to build the tRPC caller; absent means the RPC commands refuse. */
  apiOptions?: HttpApiOptions;
  getPythonBridgeReady?: () => boolean;
}

/** What every handler is given: the envelope, pre-read of its two id fields. */
interface CommandContext {
  command: string;
  data: Record<string, unknown>;
  jobId?: string;
  workflowId?: string;
  requestId?: string;
}

type CommandHandler = (
  ctx: CommandContext
) => Promise<Record<string, unknown> | null>;

/**
 * The client's command surface: one dispatch table over the wire commands,
 * plus the two guards a deployed app's visitor is held to. It is the one place
 * that composes the other domain classes, and it composes them through their
 * methods — `get_status` and `stop` ask the job region, `set_permission_mode`
 * and `chat_message` ask the chat handler, `inference` and the direct
 * generation commands ask the inference handler. None of their state is
 * reachable from here.
 */
export class CommandRouter {
  /**
   * `generate_media` calls still running on this connection, by request id.
   * `cancel_generation` aborts through this map, which is why the command
   * cannot block the receive loop.
   */
  private readonly mediaGenerations = new Map<string, AbortController>();
  /** Detached RPCs that have not answered yet. */
  private readonly detached = new Set<Promise<void>>();

  constructor(private readonly deps: CommandRouterDeps) {}

  /**
   * Resolves once every detached RPC this connection started has sent its
   * reply. The receive loop waits on it before the connection is torn down,
   * which keeps the teardown timing a blocking `generate_media` had.
   */
  async settled(): Promise<void> {
    while (this.detached.size > 0) {
      await Promise.allSettled([...this.detached]);
    }
  }

  /**
   * Answer one command. Returns the legacy reply frame the caller sends, or
   * `null` when the handler already sent its own frame (every RPC command
   * does, in {@link runRpc}).
   *
   * Unknown commands answer `{ error: "Unknown command" }` — a build that does
   * not implement a command is not a malformed frame.
   */
  async handle(
    command: string,
    data: Record<string, unknown>,
    requestId?: string
  ): Promise<Record<string, unknown> | null> {
    const session = this.deps.session;
    const jobId = isString(data.job_id) ? data.job_id : undefined;
    const workflowId = isString(data.workflow_id)
      ? data.workflow_id
      : undefined;
    log.debug("Command", { command });

    // A deployed app's visitor reaches this runner as the app's owner, so the
    // dispatch below would answer them the way it answers the owner. It is an
    // allowlist rather than a denylist so that a command added later is
    // refused here until someone decides it belongs — the alternative is a
    // stranger reading somebody's assets because a table entry grew.
    if (session.appSession && !isAppSessionCommandAllowed(command)) {
      log.warn("Command refused for an app session", {
        command,
        applicationId: session.appSession.applicationId
      });
      return { error: "This command is not available for a published app" };
    }

    // Every allowed command except `run_job` and `get_status` addresses a run
    // that already exists, by id, and
    // the runner resolves a run by (user, job id) — where the user is the app's
    // *owner*. Without this, a job id from the owner's editor would replay
    // that run's frames, or cancel it, over a visitor's connection. The
    // ledger is what says which runs belong to this app: an app run reserves
    // its row before the job exists, so a job with no row here was not started
    // by this app. `run_job` is excluded because it *creates* the row — it
    // reserves against the app's budget inside `admitApplicationRun`, and
    // `confineAppSessionRun` above is what confines it.
    if (session.appSession && jobId && command !== "run_job") {
      const owned = await invocationBelongsToApplication(
        session.appSession.applicationId,
        jobId
      ).catch((err) => {
        // Fail closed: a ledger read that never completed is not evidence the
        // run belongs to this app.
        session.logError("app-session job ownership check failed", err);
        return false;
      });
      if (!owned) {
        log.warn("Job command refused for an app session", {
          command,
          jobId,
          applicationId: session.appSession.applicationId
        });
        return { error: "That run does not belong to this app" };
      }
    }

    const handler = this.handlers[command];
    if (!handler) return { error: "Unknown command" };
    const run = () => handler({ command, data, jobId, workflowId, requestId });
    // `stream_input` carries one frame of a streamed input, so a span per frame is noise.
    if (command === "stream_input") return run();
    // Like an HTTP request span, a command span starts its own trace. A run it
    // starts registers its own root (see `withRunTrace`).
    return context.with(ROOT_CONTEXT, () =>
      withSpan("ws.command", { "rpc.system": "websocket", "rpc.method": command }, run)
    );
  }

  /**
   * Invoke a tRPC procedure and send back a single `rpc_response` frame
   * correlating to the command's `request_id`. Returns `null` so the receive
   * loop skips the legacy auto-send (the frame has already been sent here).
   *
   * Errors thrown by the procedure are mapped to `rpc_response.error` using
   * the `apiCode` cause attached by `throwApiError` in the tRPC layer.
   *
   * Public because the lifecycle suite drives an RPC frame straight at it,
   * without a tRPC caller behind the command it names.
   */
  async runRpc<TResult>(
    command: string,
    requestId: string | null | undefined,
    fn: () => Promise<TResult>
  ): Promise<Record<string, unknown> | null> {
    if (!isNonEmptyString(requestId)) {
      return { error: "request_id is required for RPC commands" };
    }
    try {
      const result = await fn();
      await this.deps.session.send({
        type: "rpc_response",
        request_id: requestId,
        command,
        result
      });
    } catch (err) {
      const trpc = err as {
        code?: string;
        message?: string;
        cause?: { apiCode?: string };
      };
      const code = trpc.cause?.apiCode ?? trpc.code ?? "INTERNAL_ERROR";
      const internalMessage = trpc.message ?? String(err);
      const error: RpcErrorPayload = {
        code,
        message: internalMessage,
        retryable: isSdkV1RetryableError(code, internalMessage),
        apiCode: trpc.cause?.apiCode ?? null,
        trpcCode: trpc.code
      };
      await this.deps.session.send({
        type: "rpc_response",
        request_id: requestId,
        command,
        error
      });
    }
    return null;
  }

  /**
   * Refuse work that would start on a machine that is going away, then close
   * the socket so the client's retry connects to one that is staying — as soon
   * as the turn or run this connection is already driving has settled, since
   * closing on top of that one would only strand its output. The error frame
   * is sent here, so the caller returns `null` and the receive loop adds
   * nothing after it.
   */
  private async refuseWhileDraining(scope: {
    threadId?: string;
    workflowId?: string;
  }): Promise<null> {
    await this.deps.session.send({
      type: "error",
      message: "This server is restarting. Reconnect and try again.",
      thread_id: scope.threadId ?? null,
      workflow_id: scope.workflowId ?? null
    });
    this.deps.host.closeForDrain();
    return null;
  }

  /**
   * Build a tRPC caller bound to this connection's `userId`. Used to dispatch
   * the read-only RPC commands (list_workflows, get_workflow, list_assets,
   * get_asset, list_nodes, get_node) onto the existing tRPC routers — single
   * source of truth, no logic duplication.
   */
  private getTrpcCaller() {
    const { session, apiOptions } = this.deps;
    if (!session.nodeRegistry || !apiOptions || !session.pythonBridge) {
      throw new Error(
        "RPC commands require nodeRegistry, apiOptions, and pythonBridge"
      );
    }
    const factory = createCallerFactory(appRouter);
    return factory({
      userId: session.userId,
      localPaths: session.localPaths,
      registry: session.nodeRegistry,
      apiOptions,
      pythonBridge: session.pythonBridge,
      getPythonBridgeReady: this.deps.getPythonBridgeReady ?? (() => true)
    });
  }

  /**
   * The acestep provider's resolution for this connection's user, so the
   * setup status reads that user's settings the way a generation does.
   * Undefined when the session cannot resolve providers.
   */
  private async aceStepResolution(): Promise<AceStepResolution | undefined> {
    const resolve = this.deps.session.resolveProvider;
    if (!resolve) return undefined;
    const provider = await resolve("acestep", this.deps.session.requireUserId());
    return provider instanceof AceStepProvider ? provider.resolution() : undefined;
  }

  /**
   * Run an ACE-Step setup command for an admin. While the operation it starts
   * runs, its progress is pushed to this connection as `acestep_setup_progress`.
   */
  private runAceStepSetup(
    command: string,
    requestId: string | undefined,
    start: (
      service: ReturnType<typeof aceStepSetupService>,
      resolution: AceStepResolution | undefined
    ) => Promise<AceStepSetupResult>
  ): Promise<Record<string, unknown> | null> {
    return this.runRpc(command, requestId, async () => {
      const service = aceStepSetupService();
      const resolution = await this.aceStepResolution();
      if (!(await isAdmin(this.deps.session.requireUserId()))) {
        return {
          accepted: false,
          reason: "not_admin",
          status: await service.status(resolution)
        } satisfies AceStepSetupResult;
      }
      const stop = service.subscribe((operation) => {
        this.deps.session
          .send({ type: "acestep_setup_progress", operation })
          .catch((err: unknown) => this.deps.session.logError("acestep_setup_progress send failed", err));
        if (operation.state !== "running") {
          stop();
        }
      });
      const result = await start(service, resolution);
      if (!result.accepted) {
        stop();
      }
      return result;
    });
  }

  private readonly handlers: Record<string, CommandHandler> = {
    clear_models: () => this.deps.host.clearModels(),

    run_job: async ({ data, workflowId }) => {
      if (isDraining()) return this.refuseWhileDraining({ workflowId });
      // SAFETY: the wire command's `data` is the run request. Every read
      // is `req.workflow_id ?? …`, so the field the interface declares
      // required is in practice optional — making it so in `@nodetool-ai/
      // protocol` is the truthful fix and reaches every client.
      await this.deps.jobs.runJob(data as unknown as RunJobRequest);
      return { message: "Job started", workflow_id: workflowId ?? null };
    },

    reconnect_job: async ({ data, jobId, workflowId }) => {
      if (!jobId) return { error: "job_id is required" };
      // Await so an error can't escape as an unhandled rejection; reconnectJob
      // only replays state (it does not run the job), so this stays quick.
      await this.deps.jobs
        .reconnectJob(jobId, workflowId, resumeLastSeq(data))
        .catch((err) => {
          log.warn("reconnect_job failed", { jobId, error: String(err) });
        });
      return {
        message: `Reconnecting to job ${jobId}`,
        job_id: jobId,
        workflow_id: workflowId ?? null
      };
    },

    stream_input: async ({ data, jobId, workflowId }) => {
      if (!jobId) return { error: "job_id is required" };
      const target = this.deps.jobs.resolveJobControl(jobId);
      log.info("stream_input command", {
        jobId,
        hasActive: !!target,
        inputName: data.input,
        handle: data.handle,
        hasValue: data.value !== undefined,
        activeJobIds: this.deps.jobs.activeJobIds()
      });
      if (!target) return { error: "No active job/context" };
      const inputName = isString(data.input) ? data.input : "";
      if (!inputName.trim()) return { error: "Invalid input name" };
      const value = data.value;
      const handle = isString(data.handle) ? data.handle : undefined;
      try {
        await target.hooks.pushInput(inputName, value, handle);
        return {
          message: "Input item streamed",
          job_id: jobId,
          workflow_id: workflowId ?? target.workflowId
        };
      } catch (err) {
        log.error("stream_input failed", {
          error: err instanceof Error ? err.message : String(err)
        });
        return {
          error: err instanceof Error ? err.message : String(err),
          job_id: jobId,
          workflow_id: workflowId ?? target.workflowId
        };
      }
    },

    end_input_stream: async ({ data, jobId, workflowId }) => {
      if (!jobId) return { error: "job_id is required" };
      const target = this.deps.jobs.resolveJobControl(jobId);
      if (!target) return { error: "No active job/context" };
      const inputName = isString(data.input) ? data.input : "";
      if (!inputName.trim()) return { error: "Invalid input name" };
      const handle = isString(data.handle) ? data.handle : undefined;
      try {
        target.hooks.finishInputStream(inputName, handle);
        return {
          message: "Input stream ended",
          job_id: jobId,
          workflow_id: workflowId ?? target.workflowId
        };
      } catch (err) {
        return {
          error: err instanceof Error ? err.message : String(err),
          job_id: jobId,
          workflow_id: workflowId ?? target.workflowId
        };
      }
    },

    cancel_job: async ({ jobId, workflowId }) => {
      if (!jobId) return { error: "job_id is required" };
      return this.deps.jobs.cancelJob(jobId, workflowId);
    },

    // Live parameter path: push property changes into a running job's
    // node executors (e.g. synth knobs while a patch plays). Misses are
    // not errors — the canvas already holds the value for the next run.
    update_node_properties: async ({ data, jobId }) => {
      if (!jobId) return { error: "job_id is required" };
      const nodeId = data.node_id;
      const properties = data.properties;
      if (!isNonEmptyString(nodeId)) {
        return { error: "node_id is required" };
      }
      if (!isObjectLike(properties)) {
        return { error: "properties must be an object" };
      }
      const target = this.deps.jobs.resolveJobControl(jobId);
      const applied =
        target?.hooks.updateNodeProperties(
          nodeId,
          properties as Record<string, unknown>
        ) ?? false;
      return { applied };
    },

    get_status: async ({ jobId }) => this.deps.jobs.getStatus(jobId),

    set_mode: async ({ data }) => {
      const mode = data.mode;
      if (mode !== "binary" && mode !== "text") {
        return { error: "mode must be binary or text" };
      }
      this.deps.host.setMode(mode);
      return { message: `Mode set to ${mode}` };
    },

    set_local_paths: async ({ data }) => {
      if (typeof data.enabled !== "boolean") {
        return { error: "enabled must be true or false" };
      }
      // The same rule as `storage.localPaths`. A deployed app's visitor never
      // reaches this command: it is not on the app-session allowlist.
      const enabled = data.enabled && externalAssetsAvailable();
      this.deps.host.setLocalPaths(enabled);
      return {
        message: enabled ? "Local paths on" : "Local paths off",
        local_paths: enabled
      };
    },

    set_open_project: async ({ data }) => {
      const projectId = data.project_id;
      if (projectId !== null && !isNonEmptyString(projectId)) {
        return { error: "project_id must be a project id or null" };
      }
      await this.deps.host.setOpenProject(projectId);
      return { message: "Open project set", project_id: projectId };
    },

    set_permission_mode: async ({ data }) => {
      const threadId = data.thread_id;
      const mode = data.permission_mode;
      if (!isNonEmptyString(threadId)) {
        return { error: "thread_id is required for set_permission_mode" };
      }
      if (mode !== "plan" && mode !== "default" && mode !== "auto") {
        return { error: "permission_mode must be plan, default, or auto" };
      }
      this.deps.chat.setPermissionMode(threadId, mode);
      return {
        message: `Permission mode set to ${mode}`,
        thread_id: threadId
      };
    },

    chat_message: async ({ data }) => {
      const { session, chat, host } = this.deps;
      const threadId = data.thread_id;
      if (!isNonEmptyString(threadId)) {
        return { error: "thread_id is required for chat_message command" };
      }
      // Before the user message is persisted: a row written here would be
      // answered by nothing, and the client's retry would send it twice.
      if (isDraining()) return this.refuseWhileDraining({ threadId });
      const { seq, signal, controller } = chat.beginTurn();
      // A resilient session decouples the turn from this socket: frames are
      // seq-stamped and buffered so a client that disconnects mid-turn can
      // replay what it missed. Opening supersedes (aborts) any prior turn
      // still running for this thread — including one detached from a dead
      // connection.
      const turn = chatTurnRegistry.open(
        session.requireUserId(),
        threadId,
        controller,
        host.chatTurnHooks()
      );
      turn.attach(host.chatDeliveryTarget, turn.lastSeq);
      host.forgetAdoptedSession(threadId);
      host.setChatTurnSession(turn);
      // Error frames must be sent (and buffered) before the session
      // finishes, so the catch runs inside the chain the finally closes.
      void chat
        .handleChatMessage(data, seq, signal)
        .catch(async (err) => {
          session.logError("chat_message processing failed", err);
          await session.send({
            type: "error",
            message: err instanceof Error ? err.message : String(err),
            thread_id: threadId
          });
        })
        .finally(() => {
          chat.endTurn(controller);
          turn.finish();
          if (host.getChatTurnSession() === turn) {
            host.setChatTurnSession(null);
          }
        });
      return {
        message: "Chat message processing started",
        thread_id: threadId
      };
    },

    // Discovery for a client that starts with no local state (a page
    // reload): report every turn of this user still running so the
    // client can reattach each thread with `resume_chat`.
    list_chat_turns: async () => {
      const { session, host } = this.deps;
      const sessions = chatTurnRegistry.listRunningForUser(
        session.requireUserId()
      );
      for (const s of sessions) {
        await host.sendToSocket({
          type: "chat_turn_active",
          thread_id: s.threadId,
          status: "running",
          last_seq: s.lastSeq
        });
      }
      return { message: "Chat turns listed", count: sessions.length };
    },

    resume_chat: async ({ data }) => {
      const { session, host } = this.deps;
      const threadId = isString(data.thread_id) ? data.thread_id : "";
      if (!threadId) {
        return { error: "thread_id is required for resume_chat command" };
      }
      const lastSeq = isFiniteNumber(data.last_seq) ? data.last_seq : 0;
      const turn = chatTurnRegistry.get(session.requireUserId(), threadId);
      if (!turn) {
        // Nothing to replay: no turn ran here, or retention elapsed. The
        // persisted thread history over REST is the client's fallback.
        await host.sendToSocket({
          type: "chat_resumed",
          thread_id: threadId,
          status: "unknown",
          last_seq: 0,
          replay_count: 0,
          replay_incomplete: false
        });
        return { message: "No chat turn to resume", thread_id: threadId };
      }
      // last_seq <= 0 is a fresh client (page reload): it has no frame
      // state, but the persisted head of the turn is reachable over REST.
      // Replay only what REST cannot provide — frames after the turn's
      // last `message` frame — and flag the replay incomplete so the
      // client reconciles history from REST.
      const fresh = lastSeq <= 0;
      const { replay, incomplete } = turn.attach(
        host.chatDeliveryTarget,
        fresh ? turn.freshAttachSeq() : lastSeq
      );
      if (turn.status === "running" && host.getChatTurnSession() !== turn) {
        host.adoptSession(threadId, turn);
      }
      // Header first, then the missed tail; live frames queue behind them
      // on the session's ordered delivery chain.
      await turn.deliverReplay(host.chatDeliveryTarget, [
        {
          type: "chat_resumed",
          thread_id: threadId,
          status: turn.status,
          last_seq: turn.lastSeq,
          replay_count: replay.length,
          replay_incomplete: fresh || incomplete
        },
        ...replay
      ]);
      return {
        message: "Chat resumed",
        thread_id: threadId,
        replay_count: replay.length
      };
    },

    inference: async ({ data }) => {
      const { session, chat, inference } = this.deps;
      const { seq, signal, controller } = chat.beginTurn();
      const task = inference
        .handleInference(data, seq, signal)
        .finally(() => chat.endTurn(controller));
      void task.catch(async (err) => {
        session.logError("inference processing failed", err);
        await session.send({
          type: "error",
          message: err instanceof Error ? err.message : String(err)
        });
      });
      return { message: "Inference started" };
    },

    stop: async ({ data, jobId }) => {
      const { session, chat, jobs, host } = this.deps;
      const threadId = isString(data.thread_id) ? data.thread_id : undefined;
      // Always increment seq to cancel any in-progress chat or inference
      chat.bumpRequestSeq();
      // …and abort it for real. The seq bump alone only discards output at
      // yield boundaries; the signal interrupts blocked awaits and stops
      // providers that own a subprocess.
      chat.cancel();
      host.cancelRpcCalls();
      if (jobId) {
        await jobs.stopJob(jobId);
      }
      const stopScope = threadId ?? jobId;
      if (stopScope) {
        host.cancelToolScope(stopScope);
      }
      // The thread's turn may be executing on a previous connection's
      // runner (detached or adopted after a reconnect) — abort it there.
      if (threadId) {
        const registered = chatTurnRegistry.get(
          session.requireUserId(),
          threadId
        );
        if (registered && registered.status === "running") {
          registered.abort("stop");
        }
      }
      await session.send({
        type: "generation_stopped",
        message: "Generation stopped by user",
        job_id: jobId ?? null,
        thread_id: threadId ?? null
      });
      return {
        message: "Stop command processed",
        job_id: jobId ?? null,
        thread_id: threadId ?? null
      };
    },

    list_workflows: async ({ command, data, requestId }) => {
      const caller = this.getTrpcCaller();
      return this.runRpc(command, requestId, () =>
        caller.workflows.list(
          data as Parameters<typeof caller.workflows.list>[0]
        )
      );
    },

    get_workflow: async ({ command, data, requestId }) => {
      const caller = this.getTrpcCaller();
      return this.runRpc(command, requestId, () =>
        caller.workflows.get({ id: String(data.id ?? "") })
      );
    },

    list_assets: async ({ command, data, requestId }) => {
      const caller = this.getTrpcCaller();
      return this.runRpc(command, requestId, () =>
        caller.assets.list(data as Parameters<typeof caller.assets.list>[0])
      );
    },

    get_asset: async ({ command, data, requestId }) => {
      const caller = this.getTrpcCaller();
      return this.runRpc(command, requestId, () =>
        caller.assets.get({ id: String(data.id ?? "") })
      );
    },

    list_nodes: async ({ command, data, requestId }) => {
      const caller = this.getTrpcCaller();
      return this.runRpc(command, requestId, () =>
        caller.nodes.list(data as Parameters<typeof caller.nodes.list>[0])
      );
    },

    get_node: async ({ command, data, requestId }) => {
      const caller = this.getTrpcCaller();
      return this.runRpc(command, requestId, () =>
        caller.nodes.get({ node_type: String(data.node_type ?? "") })
      );
    },

    /**
     * What became of a set of `generate_media` requests (PRD § 7.4).
     *
     * A `generate_media` reply is an `rpc_response` with no `job_id` and no
     * `thread_id`, so it is written to the socket that asked and dropped if
     * that socket has gone. A client that reloads mid-render therefore cannot
     * receive it by re-subscribing — the frame was already delivered to a dead
     * socket. The generation row outlives the socket, so it asks here instead,
     * naming the request ids it persisted before sending.
     *
     * Answers only for the caller's own rows, and only for the ids it named:
     * an id with no row comes back absent, which the client reads as "still
     * unknown" rather than as a failure.
     */
    lookup_generations: async ({ command, data, requestId }) => {
      const userId = this.deps.session.requireUserId();
      const ids = Array.isArray(data.request_ids)
        ? data.request_ids.filter(isString)
        : [];
      return this.runRpc(command, requestId, async () => {
        const rows = await Prediction.byRequestIds(userId, ids);
        // Newest first out of the query, so the first row for an id wins and
        // a retry's later row does not lose to the attempt it replaced.
        const seen = new Set<string>();
        const generations = [];
        for (const row of rows) {
          const id = row.request_id;
          if (!id || seen.has(id)) {
            continue;
          }
          seen.add(id);
          const referenceFields: {
            media_edit_references?: unknown;
            music_takes?: unknown;
            timing?: unknown;
            music_status?: unknown;
          } = {};
          if (row.parameters?.media_edit_references) {
            referenceFields.media_edit_references = row.parameters.media_edit_references;
          }
          // Music mode takes and timing (MUSIC-MODE.md section 10), and while
          // the row runs, whether the backend has started the job.
          if (row.parameters?.music_takes) {
            referenceFields.music_takes = row.parameters.music_takes;
            referenceFields.timing = row.parameters.timing;
          }
          if (row.status === "running" && row.parameters?.music_status) {
            referenceFields.music_status = row.parameters.music_status;
          }
          generations.push({
            request_id: id,
            generation_id: row.id,
            status: publicGenerationStatus(row),
            asset_ids: row.asset_ids ?? [],
            error: row.error ?? null,
            ...referenceFields,
            ...durableLifecycleFields(row)
          });
        }
        return { generations };
      });
    },

    generate_text: async ({ command, data, requestId }) => {
      const { defaults, inference } = this.deps;
      const provider = String(data.provider ?? defaults.provider);
      const model = String(data.model ?? defaults.model);
      const rawMessages = Array.isArray(data.messages) ? data.messages : [];
      // Content travels as a string or as content blocks. The blocks are how a
      // caller sends a picture to look at — the storyboard's "Add your own
      // style" reads reference images this way — and the providers take the
      // same shape here as they do from a chat turn.
      const messages: Array<{ role: string; content: DirectTextContent }> =
        rawMessages.length > 0
          ? rawMessages.map((m) => {
              const msg = m as Record<string, unknown>;
              return {
                role: isString(msg.role) ? msg.role : "user",
                content: isString(msg.content)
                  ? msg.content
                  : Array.isArray(msg.content)
                    ? (msg.content as MessageContent[])
                    : ""
              };
            })
          : [];
      const system = isString(data.system) ? data.system.trim() : "";
      if (messages.length === 0) {
        const prompt = isString(data.prompt) ? data.prompt : "";
        if (system) messages.push({ role: "system", content: system });
        if (prompt.trim()) messages.push({ role: "user", content: prompt });
      } else if (system && messages[0]?.role !== "system") {
        messages.unshift({ role: "system", content: system });
      }
      const schema = isRecord(data.schema)
        ? (data.schema as Record<string, unknown>)
        : undefined;
      return this.runRpc(command, requestId, () =>
        inference.runDirectTextGeneration({
          provider,
          model,
          messages,
          // The command schema admits only a positive integer. The spend
          // estimate multiplies by this value, so it is narrowed here too.
          maxTokens:
            Number.isSafeInteger(data.max_tokens) &&
            (data.max_tokens as number) > 0
              ? (data.max_tokens as number)
              : undefined,
          schema,
          schemaName: isString(data.schema_name)
            ? (data.schema_name as string)
            : "result",
          schemaDescription: isString(data.schema_description)
            ? (data.schema_description as string)
            : "Answer with the requested structure."
        })
      );
    },

    generate_media: async ({ command, data, requestId }) => {
      const { defaults, inference } = this.deps;
      const rawMode = data.mode;
      const mode:
        | "image"
        | "image_edit"
        | "inpaint"
        | "upscale"
        | "outpaint"
        | "video"
        | "audio_to_video"
        | "video_edit"
        | "video_extend"
        | "audio"
        | "music" =
        rawMode === "image_edit"
          ? "image_edit"
          : rawMode === "inpaint"
            ? "inpaint"
            : rawMode === "upscale"
              ? "upscale"
              : rawMode === "outpaint"
                ? "outpaint"
                : rawMode === "video"
              ? "video"
              : rawMode === "audio_to_video"
                ? "audio_to_video"
                : rawMode === "video_edit"
                ? "video_edit"
                : rawMode === "video_extend"
                  ? "video_extend"
                  : rawMode === "audio"
                    ? "audio"
                    : rawMode === "music"
                      ? "music"
                      : "image";
      const provider = String(data.provider ?? defaults.provider);
      const model = String(data.model ?? defaults.model);
      const prompt = String(data.prompt ?? "");
      const sourceAssetId = isString(data.source_asset_id)
        ? (data.source_asset_id as string)
        : undefined;
      const maskAssetId = isString(data.mask_asset_id)
        ? (data.mask_asset_id as string)
        : undefined;
      const width = isNumber(data.width) ? (data.width as number) : undefined;
      const height = isNumber(data.height)
        ? (data.height as number)
        : undefined;
      const aspectRatio = isString(data.aspect_ratio)
        ? (data.aspect_ratio as string)
        : undefined;
      const resolution = isString(data.resolution)
        ? (data.resolution as string)
        : undefined;
      const strength = isNumber(data.strength)
        ? (data.strength as number)
        : undefined;
      const numInferenceSteps = isNumber(data.num_inference_steps)
        ? (data.num_inference_steps as number)
        : undefined;
      const seed = isNumber(data.seed) ? (data.seed as number) : undefined;
      const scale = isNumber(data.scale) ? (data.scale as number) : undefined;
      const rawPadding = isRecord(data.padding) ? data.padding : undefined;
      const padding = rawPadding
        ? {
            left: isNumber(rawPadding.left) ? rawPadding.left : undefined,
            right: isNumber(rawPadding.right) ? rawPadding.right : undefined,
            top: isNumber(rawPadding.top) ? rawPadding.top : undefined,
            bottom: isNumber(rawPadding.bottom) ? rawPadding.bottom : undefined
          }
        : undefined;
      const durationSeconds = isNumber(data.duration)
        ? (data.duration as number)
        : undefined;
      const variations = isNumber(data.variations)
        ? (data.variations as number)
        : undefined;
      const voice = isString(data.voice) ? (data.voice as string) : undefined;
      const speed = isNumber(data.speed) ? (data.speed as number) : undefined;
      const language = isString(data.language)
        ? (data.language as string)
        : undefined;
      const instructions = isString(data.instructions)
        ? (data.instructions as string)
        : undefined;
      const audioFormat = isString(data.audio_format)
        ? (data.audio_format as string)
        : undefined;
      const projectId = isString(data.project_id) ? data.project_id : undefined;
      const threadId = isNonEmptyString(data.thread_id) ? data.thread_id : undefined;
      const rawSourceContext = isRecord(data.source_context)
        ? data.source_context
        : undefined;
      let sourceContext: DirectMediaSourceContext | undefined =
        rawSourceContext &&
        isString(rawSourceContext.sequence_id) &&
        isString(rawSourceContext.clip_id) &&
        isString(rawSourceContext.source_asset_id) &&
        isNumber(rawSourceContext.source_start_ms) &&
        isNumber(rawSourceContext.source_end_ms) &&
        isNumber(rawSourceContext.timeline_start_ms) &&
        isNumber(rawSourceContext.timeline_duration_ms) &&
        isNumber(rawSourceContext.speed_multiplier)
          ? {
              sequenceId: rawSourceContext.sequence_id,
              clipId: rawSourceContext.clip_id,
              sourceAssetId: rawSourceContext.source_asset_id,
              sourceStartMs: rawSourceContext.source_start_ms,
              sourceEndMs: rawSourceContext.source_end_ms,
              timelineStartMs: rawSourceContext.timeline_start_ms,
              timelineDurationMs: rawSourceContext.timeline_duration_ms,
              speedMultiplier: rawSourceContext.speed_multiplier
            }
          : undefined;
      if (sourceContext && isString(rawSourceContext?.source_take_id)) {
        sourceContext = {
          ...sourceContext,
          sourceTakeId: rawSourceContext.source_take_id
        };
      }
      if (!isNonEmptyString(requestId)) {
        return { error: "request_id is required for RPC commands" };
      }
      // A render takes minutes. Awaiting it here would hold the receive loop,
      // so a `cancel_generation` for it would only be read after it finished.
      const controller = new AbortController();
      this.mediaGenerations.set(requestId, controller);
      const task: Promise<void> = this.runRpc(command, requestId, () => {
        const references = referenceMediaDataSchema.parse(data);
        const music =
          data.music === undefined
            ? undefined
            : musicGenerationRequestSchema.parse(data.music);
        return inference.runDirectMediaGeneration({
          mode,
          provider,
          model,
          prompt,
          sourceAssetId,
          audioAssetId: references.audio_asset_id,
          personConsent: references.person_consent,
          maskAssetId,
          width,
          height,
          aspectRatio,
          resolution,
          strength,
          numInferenceSteps,
          seed,
          scale,
          padding,
          durationSeconds,
          extensionMode:
            data.extension_mode === "start" || data.extension_mode === "end"
              ? data.extension_mode
              : undefined,
          variations,
          voice,
          speed,
          language,
          instructions,
          audioFormat,
          music,
          presetIds: references.preset_ids,
          capability: references.capability,
          referenceAssetIds: references.reference_asset_ids,
          entityIds: references.entity_ids,
          referenceImages: references.reference_images,
          referenceVideos: references.reference_videos,
          useReferenceVideoAudio: references.use_reference_video_audio,
          projectId,
          threadId,
          sourceContext,
          timelineContext: references.timeline_context ? {
            sequenceId: references.timeline_context.sequence_id,
            sourceClipId: references.timeline_context.source_clip_id,
            targetClipId: references.timeline_context.target_clip_id
          } : undefined,
          requestId,
          signal: controller.signal
        });
      })
        .then(() => undefined)
        .catch((err: unknown) => {
          this.deps.session.logError("generate_media reply failed", err);
        })
        .finally(() => {
          if (this.mediaGenerations.get(requestId) === controller) {
            this.mediaGenerations.delete(requestId);
          }
          this.detached.delete(task);
        });
      this.detached.add(task);
      return null;
    },

    /**
     * Stop `generate_media` requests by the request ids the client sent them
     * with. A call still running on this connection is aborted. Every
     * generation row those ids opened is cancelled the way the
     * `cancel_generation` capability cancels one, which also reaches a call
     * started on a connection that has since gone. Without this, a Cancel
     * followed by Generate paid for both renders.
     */
    cancel_generation: async ({ command, data, requestId }) => {
      const userId = this.deps.session.requireUserId();
      const ids = Array.isArray(data.request_ids)
        ? [...new Set(data.request_ids.filter(isNonEmptyString))]
        : [];
      return this.runRpc(command, requestId, async () => {
        const aborted: string[] = [];
        for (const id of ids) {
          const controller = this.mediaGenerations.get(id);
          if (controller) {
            controller.abort(new Error("Generation cancelled"));
            this.mediaGenerations.delete(id);
            aborted.push(id);
          }
        }
        const rows = await Prediction.byRequestIds(userId, ids);
        const generations = [];
        for (const row of rows) {
          const outcome = await cancelGenerationForUser(row.id, userId);
          generations.push({
            request_id: row.request_id,
            generation_id: row.id,
            status: outcome.status
          });
        }
        return { aborted, generations };
      });
    },

    /**
     * ACE-Step first-run setup for the music panel (MUSIC-MODE.md section
     * 12.4). Every command answers `{ accepted, reason, status }`. Starting
     * an install or a download installs software on the server, so it is
     * limited to admins, which is every user of a local server.
     */
    acestep_setup_status: ({ command, requestId }) =>
      this.runRpc(command, requestId, async () => ({
        accepted: true,
        reason: null,
        status: await aceStepSetupService().status(await this.aceStepResolution())
      })),

    acestep_install: ({ command, requestId }) =>
      this.runAceStepSetup(command, requestId, (service, resolution) => service.startInstall(resolution)),

    acestep_download_models: ({ command, data, requestId }) =>
      this.runAceStepSetup(command, requestId, (service, resolution) =>
        service.startModelDownload(aceStepDownloadModelsDataSchema.parse(data).set, resolution)
      ),

    acestep_setup_cancel: ({ command, requestId }) =>
      this.runAceStepSetup(command, requestId, (service, resolution) => service.cancel(resolution)),

    transcribe_audio: async ({ command, data, requestId }) => {
      const { defaults, inference } = this.deps;
      const provider = String(data.provider ?? defaults.provider);
      const model = String(data.model ?? defaults.model);
      const assetId = isString(data.asset_id) ? (data.asset_id as string) : "";
      const language = isString(data.language)
        ? (data.language as string)
        : undefined;
      return this.runRpc(command, requestId, () =>
        inference.runDirectTranscription({ provider, model, assetId, language })
      );
    }
  };
}
