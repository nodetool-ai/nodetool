/**
 * The generation envelope behind `NodeContext.runGeneration`,
 * `runProviderPrediction`, `streamProviderPrediction`, `textToSpeechEncoded`,
 * `textToMusic` and `audioToAudio`: the prediction messages, the receipt
 * scope, the durable lifecycle callbacks, persistence and the content-filter
 * retry, over a {@link GenerationHost}. See `context-host.ts` for the host
 * contract and the QuickJS constraints.
 */
import type {
  AssetRef,
  GenerationOrigin,
  GenerationReceipt,
  ProcessingMessage
} from "@nodetool-ai/protocol";
import {
  buildAssetGenerationMetadata,
  getMcpOAuthPreset,
  isRecord
} from "@nodetool-ai/protocol";
import type {
  GenerationOutputAsset,
  GenerationRequest,
  GenerationResult,
  GenerationRunOptions,
  ProviderCapability,
  ProviderPredictionRequest
} from "../context.js";
import {
  GenerationScopeError,
  type GenerationProviderRequestOptions,
  currentGenerationProviderResult,
  getAttachedGenerationOutputs,
  isAuthoritativeProviderTerminalError,
  isSubmissionUnknownError,
  runWithGenerationReceipt
} from "../generation-receipt.js";
import type { GenerationDelivery } from "../generation-registry.js";
import {
  redactGenerationOutput,
  redactGenerationParams
} from "../redact-params.js";
import {
  ACCOUNT_SPEND_LOCAL_ABORT_NOTE,
  AccountSpendDeniedError,
  PERMISSION_GATE_CONTEXT_KEY,
  enforceAccountSpendPolicy,
  type AccountSpendNotice,
  type AccountSpendSurface,
  type PermissionGateOptions
} from "../permission-gate.js";
import {
  externalMcpAccessFor,
  runWithBoundMcpServer,
  type ExternalMcpServerInfo
} from "../external-mcp-access.js";
import {
  getProviderSecretKey,
  getRegisteredProvider,
  readCredentialEnv,
  resolveActiveProviderCredential,
  resolveActiveProviderCredentialAtomic,
  resolveCredentialKeySource,
  runWithBoundProviderCredential,
  type ActiveProviderCredential
} from "../providers/provider-registry.js";
import { matchServerForProfile } from "../providers/mcp-service-profile.js";
import {
  isAccountSpendNoticeProvider,
  type BaseProvider
} from "../providers/base-provider.js";
import {
  CONTENT_FILTER_MAX_RETRIES,
  contentFilterRetryDelayMs,
  isContentFilterRefusal
} from "../providers/content-filter.js";
import { extForImageMime, sniffImageMime } from "../providers/image-mime.js";
import { sniffAudioMimeOrNull } from "../providers/audio-mime.js";
import {
  streamedMediaOf,
  type GenerationMediaSink,
  type StreamedMedia
} from "../streamed-media.js";
import type {
  EncodedAudioResult,
  Message,
  ProviderStreamItem
} from "../providers/types.js";
import { withSpan } from "../tracing-helpers.js";
import type {
  GenerationAssetArgs,
  GenerationContext,
  GenerationHost,
  GenerationStreamAssetArgs
} from "./context-host.js";
import {
  dispatchCapability,
  textToMusicParams,
  textToSoundParams
} from "./provider-dispatch.js";

export type PredictionStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

/**
 * The id of a generation whose request names none: a resource id of 32
 * lowercase hexadecimal characters, which the daemon store requires.
 */
function newGenerationId(): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string } };
  if (g.crypto?.randomUUID) return g.crypto.randomUUID().replaceAll("-", "");
  let id = "";
  while (id.length < 32) {
    id += Math.floor(Math.random() * 0x1_0000_0000)
      .toString(16)
      .padStart(8, "0");
  }
  return id;
}

/**
 * Resolves after `delayMs`, or rejects with the signal's reason when it
 * aborts first. The context's HTTP retries use it too.
 */
export function waitForRetry(
  delayMs: number,
  signal?: AbortSignal | null
): Promise<void> {
  return new Promise((resolveWait, rejectWait) => {
    if (signal?.aborted) {
      rejectWait(signal.reason ?? new Error("HTTP request aborted"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      rejectWait(signal?.reason ?? new Error("HTTP request aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolveWait();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * The asset identity of media output `mediaIndex` of `providerResult`, as the
 * durable host names it, or null.
 */
type OutputAssetOf = (
  providerResult: unknown,
  mediaIndex: number
) => GenerationOutputAsset | null;

function outputAssetResolver(
  hook: GenerationRunOptions["generationOutputAsset"],
  generationId: string,
  request: GenerationRequest
): OutputAssetOf | null {
  if (!hook) return null;
  return (providerResult, mediaIndex) =>
    hook({ generationId, request, providerResult, mediaIndex });
}

/** Raised by a durable host when an idempotent request is already owned. */
export class GenerationAlreadyAcceptedError extends Error {
  constructor(readonly generationId: string) {
    super(`Generation ${generationId} was already accepted`);
    this.name = "GenerationAlreadyAcceptedError";
  }
}

export function emitPrediction(
  context: GenerationContext,
  status: PredictionStatus,
  req: ProviderPredictionRequest,
  id: string,
  data?: unknown,
  error?: string,
  startedAt?: number,
  extra?: {
    origin?: GenerationOrigin;
    asset_ids?: string[];
    receipt?: GenerationReceipt | null;
  }
): void {
  const message: Extract<ProcessingMessage, { type: "prediction" }> = {
    type: "prediction",
    id,
    user_id: context.userId,
    node_id: req.nodeId ?? "",
    workflow_id: req.workflowId ?? context.workflowId ?? null,
    provider: req.provider,
    model: req.model,
    capability: req.capability,
    status,
    // Redacted: bytes and data URLs become their length. The row stores
    // this bag and every listener receives it.
    params: redactGenerationParams(req.params),
    data: data ?? null,
    error: error ?? null,
    duration: startedAt ? Date.now() - startedAt : null,
    origin: extra?.origin ?? generationOrigin(context, req),
    receipt: extra?.receipt ?? null
  };
  // Only a terminal message names assets; `running` has none to name.
  if (extra?.asset_ids) message.asset_ids = extra.asset_ids;
  context.emit(message);
}

/**
 * Who asked, defaulted from the context: a chat turn names its thread, a
 * run names its job and node. A capability passes `surface` and its
 * `tool_call_id` explicitly, the one id the context does not hold.
 */
function generationOrigin(
  context: GenerationContext,
  req: ProviderPredictionRequest,
  override?: Partial<GenerationOrigin>
): GenerationOrigin {
  const base: GenerationOrigin = context.threadId
    ? {
        surface: "chat",
        thread_id: context.threadId,
        job_id: context.jobId || null,
        node_id: req.nodeId ?? null
      }
    : {
        surface: "workflow",
        job_id: context.jobId || null,
        node_id: req.nodeId ?? null
      };
  if (!override) return base;
  const merged: GenerationOrigin = { ...base };
  if (override.surface !== undefined) merged.surface = override.surface;
  if (override.thread_id !== undefined) merged.thread_id = override.thread_id;
  if (override.tool_call_id !== undefined)
    merged.tool_call_id = override.tool_call_id;
  if (override.request_id !== undefined)
    merged.request_id = override.request_id;
  if (override.job_id !== undefined) merged.job_id = override.job_id;
  if (override.node_id !== undefined) merged.node_id = override.node_id;
  return merged;
}

/**
 * Run one generation: open the record, call the provider inside a receipt
 * scope, persist what came back, close the record. Every terminal state is
 * a message — `completed`, `failed`, `cancelled` — and the tracker turns
 * those into the row. Design: docs/media-generation-tracking-design.md § 5.
 */
export async function runGeneration(
  host: GenerationHost,
  req: GenerationRequest
): Promise<GenerationResult> {
  return runGenerationWith(host, req, (provider, signal) => {
    if (!provider) {
      throw new Error("Provider generation requires a provider.");
    }
    const dispatchReq: ProviderPredictionRequest = {
      ...req,
      params: { ...(req.params ?? {}), signal }
    };
    return retryContentFilterRefusal(
      host.context,
      req,
      () => dispatchCapability(host.context, provider, dispatchReq),
      signal
    );
  });
}

const UNATTENDED_SURFACES = new Set([
  "trigger",
  "schedule",
  "scheduled",
  "background",
  "cron",
  "webhook",
  "headless"
]);

const AGENT_SURFACES = new Set([
  "chat",
  "agent",
  "subagent",
  "code",
  "codeact",
  "mcp"
]);

function inferAccountSpendSurface(
  originSurface: string | null | undefined,
  gate: PermissionGateOptions | null,
  interactiveUserAction?: boolean
): AccountSpendSurface {
  if (interactiveUserAction === true) return "interactive_ui";
  const normalized = originSurface?.trim().toLowerCase() ?? "";
  if (UNATTENDED_SURFACES.has(normalized)) return "unattended";
  if (gate?.isHeadless === true) {
    return gate.executionMode === "manual" ? "workflow_manual" : "unattended";
  }
  if (AGENT_SURFACES.has(normalized)) return "agent";
  if (normalized === "workflow") return "workflow_manual";
  if (gate !== null) return "agent";
  return "interactive_ui";
}

interface GenerationContextExtras {
  get?<T = unknown>(key: string, defaultValue?: T): T;
  getSecret?(key: string): Promise<string | null | undefined>;
}

function readContextVar(context: GenerationContext, key: string): unknown {
  const extras = context as GenerationContext & GenerationContextExtras;
  return typeof extras.get === "function" ? extras.get<unknown>(key) : undefined;
}

async function resolveBoundGenerationCredential(
  context: GenerationContext,
  providerId: string
): Promise<ActiveProviderCredential | null> {
  if (getProviderSecretKey(providerId) === null) return null;
  if (context.userId) {
    const atomic = await resolveActiveProviderCredentialAtomic(
      providerId,
      context.userId
    );
    if (atomic !== undefined) return atomic;
  }
  const extras = context as GenerationContext & GenerationContextExtras;
  if (typeof extras.getSecret !== "function") return null;
  const getSecret = extras.getSecret.bind(extras);
  const active = await resolveActiveProviderCredential(providerId, (key) =>
    getSecret(key)
  );
  if (!active) return null;
  const hostSource = await resolveCredentialKeySource(
    active.key,
    context.userId
  );
  const keySource: "user" | "server" =
    hostSource ??
    (readCredentialEnv(active.key) === active.value ? "server" : "user");
  return { ...active, keySource };
}

function isPermissionGateLike(value: unknown): value is PermissionGateOptions {
  if (!isRecord(value)) return false;
  return (
    typeof value.mode === "string" &&
    value.sessionAllow instanceof Set &&
    typeof value.requestApproval === "function"
  );
}

function readRequestedCount(params: Record<string, unknown> | undefined): number {
  for (const field of ["count", "num_images", "variations"] as const) {
    const raw = params?.[field];
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      return Math.trunc(raw);
    }
  }
  return 1;
}

/**
 * Resolve the canonical MCP server for a profile-backed provider and enforce
 * D7 account spend policy in the generation seam before dispatch.
 *
 * Fails CLOSED when server enumeration fails, no matching server exists, or
 * an OAuth connection is disconnected / requires reconnection.
 */
async function resolveAndCheckMcpAccountSpendPolicy(
  host: GenerationHost,
  req: GenerationRequest,
  origin: GenerationOrigin,
  signal: AbortSignal
): Promise<ExternalMcpServerInfo | null> {
  const reg = getRegisteredProvider(req.provider);
  const connection = reg?.metadata.connection;
  if (!connection || connection.kind !== "mcp") return null;

  const serviceName = reg.metadata.displayName;
  const requestCount = readRequestedCount(req.params);
  const fallbackNotice: AccountSpendNotice = {
    service: serviceName,
    accountLabel: null,
    requestCount,
    estimate: null,
    balance: null
  };

  const access = externalMcpAccessFor({ userId: host.context.userId });
  if (!access) {
    throw new AccountSpendDeniedError(
      "generation_disabled",
      `Connect ${serviceName} in Settings before generating with ${req.provider}.`,
      fallbackNotice
    );
  }

  let servers: ExternalMcpServerInfo[];
  try {
    servers = await access.servers();
  } catch (error) {
    throw new AccountSpendDeniedError(
      "generation_disabled",
      `Could not verify ${serviceName} connection state: ${
        error instanceof Error ? error.message : String(error)
      }`,
      fallbackNotice
    );
  }

  const preset = getMcpOAuthPreset(connection.service);
  const server = preset
    ? matchServerForProfile(servers, {
        resources: [preset.mcpUrl],
        legacyStdioServerIds:
          connection.service === "kling" ? ["kling_ai"] : []
      })
    : null;
  if (!server) {
    throw new AccountSpendDeniedError(
      "generation_disabled",
      `Connect ${serviceName} in Settings before generating with ${req.provider}.`,
      fallbackNotice
    );
  }

  if (server.authType === "oauth" && server.connected !== true) {
    throw new AccountSpendDeniedError(
      "generation_disabled",
      `${serviceName} is disconnected. Sign in again in Settings to generate.`,
      fallbackNotice
    );
  }
  if (
    server.authType === "oauth" &&
    (typeof server.accountRef !== "string" ||
      server.accountRef.trim().length === 0)
  ) {
    throw new AccountSpendDeniedError(
      "generation_disabled",
      `${serviceName} account identity is not verified. Test or reconnect ${serviceName} in Settings before generating.`,
      fallbackNotice
    );
  }
  if (server.reconnectRequired === true) {
    throw new AccountSpendDeniedError(
      "generation_disabled",
      `${serviceName} requires reconnection. Reconnect in Settings before generating.`,
      fallbackNotice
    );
  }

  const rawGate = readContextVar(host.context, PERMISSION_GATE_CONTEXT_KEY);
  const gate = isPermissionGateLike(rawGate) ? rawGate : null;
  const generationEnabled = server.generationEnabled !== false;
  const backgroundEnabled = server.backgroundEnabled === true;
  const surface = inferAccountSpendSurface(
    origin.surface,
    gate,
    req.interactiveUserAction
  );

  let notice: AccountSpendNotice = {
    service: serviceName,
    accountLabel:
      typeof server.accountLabel === "string" &&
      server.accountLabel.trim().length > 0
        ? server.accountLabel.trim()
        : null,
    requestCount,
    estimate: null,
    balance: null
  };

  if (surface === "agent" && gate) {
    try {
      const provider = await runWithBoundMcpServer(server, () =>
        host.context.getProvider(req.provider)
      );
      if (isAccountSpendNoticeProvider(provider)) {
        const resolvedNotice = await runWithBoundMcpServer(server, () =>
          provider.getAccountSpendNotice({
            requestCount,
            model: req.model,
            userId: host.context.userId,
            signal
          })
        );
        if (resolvedNotice) {
          notice = resolvedNotice;
        }
      }
    } catch {
      // Keep the baseline notice if live account metadata lookup fails.
    }
  }

  await enforceAccountSpendPolicy({
    serverId: server.id,
    providerId: req.provider,
    service: serviceName,
    notice,
    surface,
    generationEnabled,
    backgroundEnabled,
    gate,
    toolName: req.capability
  });

  return server;
}

function runWithOptionalBoundMcpServer<T>(
  server: ExternalMcpServerInfo | null,
  fn: () => Promise<T>
): Promise<T> {
  return server ? runWithBoundMcpServer(server, fn) : fn();
}

function durableOutputForTerminal(
  capability: ProviderCapability,
  providerResult: unknown,
  output: unknown
): unknown {
  if (providerResult !== undefined) return providerResult;
  const attached = getAttachedGenerationOutputs(output);
  if (attached && attached.length > 0) {
    return {
      outputs: attached.map((item) => {
        const entry: { kind: typeof item.kind; url?: string; mimeType?: string } =
          {
            kind: item.kind
          };
        if (item.url) {
          entry.url = item.url;
        }
        if (item.mimeType) {
          entry.mimeType = item.mimeType;
        }
        return entry;
      })
    };
  }
  if (output instanceof Uint8Array) {
    const kind = VIDEO_CAPABILITIES.has(capability)
      ? "video"
      : AUDIO_CAPABILITIES.has(capability)
        ? "audio"
        : "image";
    return { outputs: [{ kind }] };
  }
  return output;
}

function isAccountBilledProvider(providerId: string): boolean {
  const reg = getRegisteredProvider(providerId);
  return (
    reg?.metadata.connection?.kind === "mcp" ||
    providerId === "krea_account" ||
    providerId === "pika" ||
    providerId === "runway" ||
    providerId === "suno"
  );
}

function terminalQueueErrorInfo(
  value: unknown
): {
  readonly state: "failed" | "cancelled";
  readonly providerRequestId: string | null;
} | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as {
    name?: unknown;
    state?: unknown;
    providerRequestId?: unknown;
    authoritativeProviderTerminal?: unknown;
  };
  if (
    (candidate.name === "ProviderQueueTerminalError" ||
      candidate.authoritativeProviderTerminal === true) &&
    (candidate.state === "failed" || candidate.state === "cancelled")
  ) {
    return {
      state: candidate.state,
      providerRequestId:
        typeof candidate.providerRequestId === "string" &&
        candidate.providerRequestId.length > 0
          ? candidate.providerRequestId
          : null
    };
  }
  return null;
}

function formatAbortErrorMessage(
  providerId: string,
  baseMessage: string,
  aborted: boolean
): string {
  if (!aborted || !isAccountBilledProvider(providerId)) return baseMessage;
  if (/remote job may still finish|confirmed cancellation/iu.test(baseMessage)) {
    return baseMessage;
  }
  return `${baseMessage} (${ACCOUNT_SPEND_LOCAL_ABORT_NOTE})`;
}

/**
 * The generation envelope around an arbitrary provider call: the same
 * record, receipt scope, persistence and terminal messages as
 * {@link runGeneration}, for a caller whose call shape the capability
 * switch has no case for — N images in one request, streamed PCM wrapped
 * into a WAV. `call` receives the provider and the generation's abort
 * signal; what it returns is the output, and its media buffers are what
 * `persist` saves.
 */
export async function runGenerationWith<T>(
  host: GenerationHost,
  req: GenerationRequest,
  call: (provider: BaseProvider | null, signal: AbortSignal) => Promise<T>,
  opts?: GenerationRunOptions
): Promise<GenerationResult<T>> {
  const id = req.id ?? newGenerationId();
  return withSpan("generation", { "generation.id": id, "generation.provider": req.provider, "generation.kind": req.capability }, async () => {
  const startedAt = Date.now();
  const origin = generationOrigin(host.context, req, req.origin);
  const controller = new AbortController();
  const signals: AbortSignal[] = [controller.signal, host.context.signal];
  if (req.signal) signals.push(req.signal);
  const signal = AbortSignal.any(signals);
  const accept =
    opts?.onGenerationAccepted ??
    host.lifecycle?.onGenerationAccepted;
  const terminal =
    opts?.onGenerationTerminal ??
    host.lifecycle?.onGenerationTerminal;
  let durableAccepted = false;
  let terminalAttempted = false;
  const registeredInRegistry = !(host.registry.isRunning?.(id) ?? false);
  if (registeredInRegistry) {
    host.registry.register(id, {
      userId: host.context.userId,
      abort: () => controller.abort(new Error("Generation cancelled"))
    });
  }
  try {
    const boundCredential = opts?.withoutProvider
      ? null
      : await resolveBoundGenerationCredential(host.context, req.provider);
    return await runWithBoundProviderCredential(req.provider, boundCredential, async () => {
    const boundMcpServer = opts?.withoutProvider
      ? null
      : await resolveAndCheckMcpAccountSpendPolicy(host, req, origin, signal);
    return await runWithOptionalBoundMcpServer(boundMcpServer, async () => {
    const accepted = await accept?.({ generationId: id, request: req });
    if (accepted?.skipProvider) {
      throw new GenerationAlreadyAcceptedError(
        accepted.existingGenerationId ?? id
      );
    }
    durableAccepted = accepted?.durable === true;
    const provider = opts?.withoutProvider
      ? null
      : await host.context.getProvider(req.provider);
    emitPrediction(host.context, "running", req, id, null, undefined, startedAt, {
      origin
    });
    const outputAssetOf = outputAssetResolver(
      opts?.generationOutputAsset ?? host.lifecycle?.generationOutputAsset,
      id,
      req
    );
    const mediaSink = generationMediaSink(host.context, id, req, outputAssetOf);
    const {
      value: output,
      receipt: recorded,
      providerResult
    } = await runWithGenerationReceipt(() => call(provider, signal), {
      providerRequestOptions: accepted ?? undefined,
      onSubmissionStarting:
        opts?.onSubmissionStarting ??
        host.lifecycle?.onSubmissionStarting,
      onProviderRequestAccepted:
        opts?.onProviderRequestAccepted ??
        host.lifecycle?.onProviderRequestAccepted,
      onProviderRequestBound:
        opts?.onProviderRequestBound ??
        host.lifecycle?.onProviderRequestBound,
      ...(mediaSink && { mediaSink })
    });
    const encoded = encodedAudioOf(output);
    const attached = getAttachedGenerationOutputs(output);
    const persistedAssets = req.persist
      ? await persistGenerationBytes(
          host.context,
          id,
          req,
          encoded
            ? [encoded.data]
            : attached && attached.length > 0
              ? attached.map((entry) => entry.bytes)
              : mediaBuffers(output),
          encoded?.mimeType,
          (mediaIndex) => outputAssetOf?.(providerResult, mediaIndex) ?? null,
          attached && attached.length > 0
            ? attached.map((entry) => entry.mimeType)
            : undefined
        )
      : [];
    const assets = persistedAssets.filter(
      (asset): asset is AssetRef => asset !== null
    );
    let delivery: GenerationDelivery | undefined;
    if (opts?.finalizeOutput) {
      try {
        delivery = await opts.finalizeOutput(output, assets);
      } catch (error) {
        delivery = {
          status: "failed",
          error: error instanceof Error ? error.message : String(error)
        };
      }
    }
    const deliveryFields: { delivery?: GenerationDelivery } = {};
    if (delivery) {
      deliveryFields.delivery = delivery;
    }
    const late = opts?.receiptAfterPersist?.() ?? null;
    const receipt: GenerationReceipt | null =
      late || recorded ? { ...(recorded ?? {}), ...(late ?? {}) } : null;
    const assetIds = assets
      .map((asset) => asset.asset_id)
      .filter((assetId): assetId is string => typeof assetId === "string");
    const durableAssetIds = persistedAssets.map(
      (asset) => asset?.asset_id ?? null
    );
    try {
      terminalAttempted = true;
      await terminal?.({
        generationId: id,
        request: req,
        status: "completed",
        output: durableOutputForTerminal(req.capability, providerResult, output),
        receipt,
        assetIds: durableAssetIds,
        ...deliveryFields
      });
    } catch (terminalError) {
      host.context.emit({
        type: "log_update",
        node_id: req.nodeId ?? "",
        node_name: req.nodeId ?? "",
        workflow_id: req.workflowId ?? host.context.workflowId ?? null,
        severity: "warning",
        content: `Generation ${id} completed but durable finalization will be recovered: ${terminalError instanceof Error ? terminalError.message : String(terminalError)}`
      });
    }
    emitPrediction(host.context, 
      "completed",
      req,
      id,
      delivery ? { delivery } : generationResultData(req.capability, output),
      undefined,
      startedAt,
      { origin, asset_ids: assetIds, receipt }
    );
    host.registry.settle(id, {
      status: "completed",
      asset_ids: assetIds,
      receipt,
      ...deliveryFields
    });
    return {
      id,
      output,
      assets,
      receipt,
      duration_ms: Date.now() - startedAt,
      ...deliveryFields
    };
    });
    });
  } catch (error) {
    const cause = error instanceof GenerationScopeError ? error.cause : error;
    const receipt =
      error instanceof GenerationScopeError ? error.receipt : null;
    const terminalQueueError = terminalQueueErrorInfo(cause);
    const survivingResults =
      error instanceof GenerationScopeError
        ? terminalQueueError?.providerRequestId
          ? error.providerResults.filter(
              (entry) =>
                entry.providerRequestId !== terminalQueueError.providerRequestId
            )
          : terminalQueueError
            ? []
            : error.providerResults
        : [];
    const providerResult =
      error instanceof GenerationScopeError
        ? survivingResults.length > 0
          ? { __nodetool_attempt_results__: survivingResults }
          : terminalQueueError
            ? undefined
            : error.providerResult
        : undefined;
    const rawMessage = cause instanceof Error ? cause.message : String(cause);
    const message = formatAbortErrorMessage(
      req.provider,
      rawMessage,
      signal.aborted
    );
    if (cause instanceof GenerationAlreadyAcceptedError) {
      if (registeredInRegistry) {
        host.registry.unregister?.(id);
      }
      throw cause;
    }
    const authoritativeTerminal =
      terminalQueueError !== null || isAuthoritativeProviderTerminalError(cause);
    const submissionUnknown = isSubmissionUnknownError(cause);
    const status: PredictionStatus =
      terminalQueueError?.state === "cancelled"
        ? "cancelled"
        : signal.aborted
          ? durableAccepted
            ? "running"
            : "cancelled"
          : durableAccepted && !authoritativeTerminal && !submissionUnknown
            ? "running"
            : "failed";
    if (durableAccepted && !terminalAttempted) {
      try {
        terminalAttempted = true;
        await terminal?.({
          generationId: id,
          request: req,
          status:
            terminalQueueError?.state === "cancelled"
              ? "cancelled"
              : authoritativeTerminal || submissionUnknown
                ? "failed"
                : "recovering",
          output: providerResult,
          error:
            submissionUnknown && !/submission_unknown|submission reply was lost/iu.test(message)
              ? `submission_unknown: ${message}`
              : message,
          receipt,
          assetIds: []
        });
      } catch {
        // The provider observation remains authoritative. The durable row
        // can be finalized by the recovery worker.
      }
    }
    if (host.insideAppRun() && !durableAccepted && !terminalAttempted) {
      try {
        terminalAttempted = true;
        await terminal?.({
          generationId: id,
          request: req,
          status: signal.aborted ? "cancelled" : "failed",
          error: message,
          receipt,
          assetIds: []
        });
      } catch {
        // Preserve the provider failure; the live ledger can retry its write.
      }
    }
    emitPrediction(host.context, status, req, id, null, message, startedAt, {
      origin,
      receipt
    });
    host.registry.settle(id, {
      status,
      error: message,
      asset_ids: [],
      receipt
    });
    throw cause;
  }
  });
}

/**
 * The path buffer `index` of a generation is saved at: the caller's path for
 * the first, then `-2`, `-3` before the extension.
 */
function numberedPath(path: string | undefined, index: number): string | undefined {
  if (!path || index === 0) return path;
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  return dot > slash + 1
    ? `${path.slice(0, dot)}-${index + 1}${path.slice(dot)}`
    : `${path}-${index + 1}`;
}

/**
 * The metadata every asset of a generation carries: its id, and the prompt
 * and settings. They ride on the asset, not only on the ledger row: the row
 * has its own retention and lives in another table, while the asset is what
 * somebody opens weeks later to make a variant.
 */
function generationAssetMetadata(
  id: string,
  req: GenerationRequest
): Record<string, unknown> {
  const provenance = buildAssetGenerationMetadata({
    prompt: req.params?.prompt,
    provider: req.provider,
    model: req.model,
    capability: req.capability,
    params: req.params
  });
  return { generation_id: id, ...provenance };
}

/** The name of output `index` of `count` outputs, with extension `ext`. */
function generationAssetName(
  id: string,
  req: GenerationRequest,
  ext: string,
  index: number,
  count: number
): string {
  // The asset's `uri` takes its extension from the name, so a caller's
  // bare name (`shot-1-still`) gets the one the bytes have; otherwise the
  // row reads `asset://<id>` while this result says `asset://<id>.<ext>`.
  const persistName =
    req.persist?.name && !/\.[a-z0-9]+$/i.test(req.persist.name)
      ? `${req.persist.name}.${ext}`
      : req.persist?.name;
  return count === 1 || !persistName
    ? (persistName ?? `${req.capability}-${startedName(id)}.${ext}`)
    : persistName.replace(/(\.[a-z0-9]+)?$/i, `-${index + 1}$1`);
}

/** The ref the seam reports for a saved asset. */
function generationAssetRef(
  assetId: string,
  mime: string,
  ext: string,
  metadata: Record<string, unknown>
): AssetRef {
  return {
    type: assetRefType(mime),
    uri: `asset://${assetId}.${ext}`,
    asset_id: assetId,
    metadata: { ...metadata }
  };
}

/**
 * Read the first bytes of `stream`, enough to sniff a container, and answer
 * them with a stream that yields every byte, those first ones included.
 */
async function peekStream(
  stream: AsyncIterable<Uint8Array>,
  minBytes: number
): Promise<{ head: Uint8Array; stream: AsyncIterable<Uint8Array> }> {
  const iterator = stream[Symbol.asyncIterator]();
  const buffered: Uint8Array[] = [];
  let size = 0;
  let done = false;
  while (size < minBytes) {
    const next = await iterator.next();
    if (next.done) {
      done = true;
      break;
    }
    buffered.push(next.value);
    size += next.value.byteLength;
  }
  const head = new Uint8Array(size);
  let offset = 0;
  for (const chunk of buffered) {
    head.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    head,
    stream: {
      async *[Symbol.asyncIterator]() {
        yield* buffered;
        if (done) return;
        try {
          for (;;) {
            const next = await iterator.next();
            if (next.done) return;
            yield next.value;
          }
        } finally {
          await iterator.return?.();
        }
      }
    }
  };
}

/**
 * The MIME of a streamed result: the caller's, the capability's, or a sniff
 * of its first bytes, as {@link generationMime} decides for bytes. Audio is
 * sniffed too, because an encoded-audio result carries its sniffed type.
 */
function streamedGenerationMime(
  req: GenerationRequest,
  head: Uint8Array,
  contentType: string | null
): string {
  if (req.persist?.mime) return req.persist.mime;
  if (AUDIO_CAPABILITIES.has(req.capability)) {
    return sniffAudioMimeOrNull(head) ?? "audio/mpeg";
  }
  if (
    VIDEO_CAPABILITIES.has(req.capability) ||
    MODEL3D_CAPABILITIES.has(req.capability) ||
    req.capability === "vectorize_image" ||
    req.capability === "svg_layering"
  ) {
    return generationMime(req.capability, head);
  }
  return (
    sniffImageMime(head) ??
    (contentType?.startsWith("image/") ? contentType : null) ??
    "image/png"
  );
}

/**
 * The sink a provider streams result downloads into, when the request asks
 * for it (`persist.stream`) and the host can store a stream. Each result
 * becomes an asset with the name, metadata and output identity
 * {@link persistGenerationBytes} gives saved bytes. A request with an exact
 * `path` keeps its results in memory: the stream store takes no path.
 */
function generationMediaSink(
  context: GenerationContext,
  id: string,
  req: GenerationRequest,
  outputAssetOf: OutputAssetOf | null
): GenerationMediaSink | null {
  const persist = req.persist;
  const createAssetFromStream = context.createAssetFromStream;
  if (
    !persist?.stream ||
    persist.path ||
    !createAssetFromStream ||
    !context.hasModelInterface("createAssetFromStream")
  ) {
    return null;
  }
  const metadata = generationAssetMetadata(id, req);
  return {
    async save({ stream, contentType, slot, signal }): Promise<StreamedMedia> {
      const peeked = await peekStream(stream, 64);
      const mime = streamedGenerationMime(req, peeked.head, contentType);
      const ext = extForGenerationMime(mime);
      // The provider recorded its result before this download.
      const outputAsset =
        outputAssetOf?.(currentGenerationProviderResult(), slot.index) ?? null;
      const args: GenerationStreamAssetArgs = {
        name: generationAssetName(id, req, ext, slot.index, slot.count),
        contentType: mime,
        stream: peeked.stream,
        parentId: persist.parentId ?? null,
        nodeId: req.nodeId ?? null,
        metadata: { ...metadata },
        ...(persist.projectId !== undefined && { projectId: persist.projectId }),
        ...(persist.directory !== undefined && { directory: persist.directory }),
        ...(signal && { signal }),
        ...(outputAsset && {
          id: outputAsset.id,
          onStaged: outputAsset.onStaged
        })
      };
      const created = await createAssetFromStream.call(context, args);
      const assetId =
        isRecord(created) && typeof created.id === "string"
          ? created.id
          : null;
      if (!assetId) {
        throw new Error("The streamed asset was saved without an id");
      }
      return { ref: generationAssetRef(assetId, mime, ext, metadata), mime };
    }
  };
}

/** One buffer as a stream of one chunk. */
async function* singleChunk(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes;
}

/**
 * Save a generation's media output as assets, stamping the generation id
 * on each. Bytes only: a segmentation result, a transcript or an embedding
 * is a result and stays on the message. A buffer the provider streamed into
 * an asset already (`streamed-media.ts`) is reported as that asset.
 *
 * A buffer whose output identity the durable host names (`outputAssetFor`)
 * goes to the stream store, which takes that identity, so a recovery save of
 * the same output finds this asset. A store with no `createAsset`, such as
 * the daemon store, saves every buffer as a one-chunk stream. The stream
 * store takes no path, so a buffer with an exact path keeps `createAsset`.
 */
async function persistGenerationBytes(
  context: GenerationContext,
  id: string,
  req: GenerationRequest,
  buffers: Uint8Array[],
  mimeOverride?: string,
  outputAssetFor?: (mediaIndex: number) => GenerationOutputAsset | null,
  perBufferMimes?: readonly (string | undefined)[]
): Promise<Array<AssetRef | null>> {
  const canSave = context.hasModelInterface("createAsset");
  const createAssetFromStream = context.hasModelInterface(
    "createAssetFromStream"
  )
    ? context.createAssetFromStream
    : undefined;
  const assets: Array<AssetRef | null> = [];
  const metadata = generationAssetMetadata(id, req);
  for (const [index, bytes] of buffers.entries()) {
    const streamed = streamedMediaOf(bytes);
    if (streamed) {
      assets.push({ ...streamed.ref, metadata: { ...streamed.ref.metadata } });
      continue;
    }
    const path = numberedPath(req.persist?.path, index);
    const mime =
      req.persist?.mime ??
      perBufferMimes?.[index] ??
      mimeOverride ??
      generationMime(req.capability, bytes);
    const ext = extForGenerationMime(mime);
    const createArgs: GenerationAssetArgs = {
      name: generationAssetName(id, req, ext, index, buffers.length),
      contentType: mime,
      content: bytes,
      parentId: req.persist?.parentId ?? null,
      nodeId: req.nodeId ?? null,
      metadata: { ...metadata },
      ...(req.persist?.projectId !== undefined && {
        projectId: req.persist.projectId
      }),
      ...(req.persist?.directory !== undefined && {
        directory: req.persist.directory
      })
    };
    if (path) createArgs.path = path;
    try {
      const outputAsset =
        createAssetFromStream && !path
          ? (outputAssetFor?.(index) ?? null)
          : null;
      // A store with only the stream import (the daemon store of a local
      // app) saves the buffer as one chunk, with no output identity.
      const stream =
        createAssetFromStream && !path && (outputAsset || !canSave)
          ? createAssetFromStream
          : undefined;
      if (!stream && !canSave) {
        assets.push(null);
        continue;
      }
      const created = stream
        ? await stream.call(context, {
            name: createArgs.name,
            contentType: mime,
            stream: singleChunk(bytes),
            parentId: createArgs.parentId,
            nodeId: createArgs.nodeId,
            metadata: createArgs.metadata,
            ...(createArgs.projectId !== undefined && {
              projectId: createArgs.projectId
            }),
            ...(createArgs.directory !== undefined && {
              directory: createArgs.directory
            }),
            ...(outputAsset && { id: outputAsset.id, onStaged: outputAsset.onStaged })
          })
        : await context.createAsset(createArgs);
      const assetId =
        isRecord(created) && typeof created.id === "string"
          ? created.id
          : null;
      if (!assetId) {
        assets.push(null);
        continue;
      }
      assets.push(generationAssetRef(assetId, mime, ext, metadata));
    } catch (error) {
      assets.push(null);
      // The generation happened and was billed; a failed save must not turn
      // it into a failed generation. The caller still gets the bytes.
      context.emit({
        type: "log_update",
        node_id: req.nodeId ?? "",
        node_name: req.nodeId ?? "",
        workflow_id: req.workflowId ?? context.workflowId ?? null,
        severity: "warning",
        content: `Generated ${mime} could not be saved as an asset: ${
          error instanceof Error ? error.message : String(error)
        }`
      });
    }
  }
  return assets;
}

/**
 * Run a prediction, retrying a content-filter refusal a bounded number of
 * times. The filter is non-deterministic — Veo refused one shot of a
 * five-shot trailer on an ordinary cinematic prompt and passed the same
 * prompt on retry — and a refused take is not charged, so the cheap answer to
 * a refusal is to ask again before failing the node that asked.
 *
 * A refusal that survives the retries is rethrown as-is, so the kernel can
 * still drop the item rather than the run.
 */
async function retryContentFilterRefusal<T>(
  context: GenerationContext,
  req: ProviderPredictionRequest,
  attemptFn: () => Promise<T>,
  signal: AbortSignal = context.signal
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await attemptFn();
    } catch (error) {
      if (
        !isContentFilterRefusal(error) ||
        attempt > CONTENT_FILTER_MAX_RETRIES
      ) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      context.emit({
        type: "log_update",
        node_id: req.nodeId ?? "",
        node_name: req.nodeId ?? "",
        workflow_id: req.workflowId ?? context.workflowId ?? null,
        severity: "warning",
        content: `${req.provider}/${req.model} content-filtered this request (attempt ${attempt} of ${CONTENT_FILTER_MAX_RETRIES + 1}); retrying. ${message}`
      });
      await waitForRetry(contentFilterRetryDelayMs(attempt), signal);
    }
  }
}

/**
 * Generate speech as an encoded audio file (mp3/wav/…). Returns null when the
 * provider doesn't implement the encoded path. Used for providers (FAL, KIE,
 * ElevenLabs) that return audio files instead of streaming PCM.
 */
export async function textToSpeechEncoded(
  host: GenerationHost,
  req: GenerationRequest
): Promise<EncodedAudioResult | null> {
  return runEncodedGeneration(host, req, async (provider, signal) => {
    const params = req.params ?? {};
    return provider.textToSpeechEncoded({
      signal,
      text: String(params.text ?? ""),
      model: req.model,
      voice: params.voice as string | undefined,
      speed: params.speed as number | undefined,
      referenceAudio: params.reference_audio as Uint8Array | undefined,
      referenceText: params.reference_text as string | undefined,
      language: params.language as string | undefined,
      instructions: params.instructions as string | undefined,
      audioFormat: params.audioFormat as string | undefined
    });
  });
}

/**
 * The generation lifecycle for the encoded-audio paths: same id on every
 * message, origin on `running`, the receipt on the terminal message,
 * `cancelled` on abort. These return an encoded result rather than bytes,
 * so the caller persists.
 */
export async function runEncodedGeneration<T>(
  host: GenerationHost,
  req: GenerationRequest,
  call: (provider: BaseProvider, signal: AbortSignal) => Promise<T>
): Promise<T> {
  const id = req.id ?? newGenerationId();
  const startedAt = Date.now();
  const origin = generationOrigin(host.context, req, req.origin);
  const controller = new AbortController();
  const signals: AbortSignal[] = [controller.signal, host.context.signal];
  if (req.signal) signals.push(req.signal);
  const signal = AbortSignal.any(signals);
  const accept = host.lifecycle?.onGenerationAccepted;
  const terminal = host.lifecycle?.onGenerationTerminal;
  let durableAccepted = false;
  let terminalAttempted = false;
  let accepted: GenerationProviderRequestOptions | void;
  const registeredInRegistry = !(host.registry.isRunning?.(id) ?? false);
  if (registeredInRegistry) {
    host.registry.register(id, {
      userId: host.context.userId,
      abort: () => controller.abort(new Error("Generation cancelled"))
    });
  }
  try {
    const boundCredential = await resolveBoundGenerationCredential(
      host.context,
      req.provider
    );
    return await runWithBoundProviderCredential(req.provider, boundCredential, async () => {
    const boundMcpServer = await resolveAndCheckMcpAccountSpendPolicy(
      host,
      req,
      origin,
      signal
    );
    return await runWithOptionalBoundMcpServer(boundMcpServer, async () => {
    accepted = await accept?.({ generationId: id, request: req });
    if (accepted?.skipProvider) {
      throw new GenerationAlreadyAcceptedError(
        accepted.existingGenerationId ?? id
      );
    }
    durableAccepted = accepted?.durable === true;
    const provider = await host.context.getProvider(req.provider);
    emitPrediction(host.context, "running", req, id, null, undefined, startedAt, {
      origin
    });
    const { value, receipt, providerResult } = await runWithGenerationReceipt(
      () => call(provider, signal),
      {
        providerRequestOptions: accepted ?? undefined,
        onSubmissionStarting: host.lifecycle?.onSubmissionStarting,
        onProviderRequestAccepted:
          host.lifecycle?.onProviderRequestAccepted,
        onProviderRequestBound:
          host.lifecycle?.onProviderRequestBound
      }
    );
    const encoded = encodedAudioOf(value);
    const outputAssetOf = outputAssetResolver(
      host.lifecycle?.generationOutputAsset,
      id,
      req
    );
    const persistedAssets =
      req.persist && encoded
        ? await persistGenerationBytes(host.context, 
            id,
            req,
            [encoded.data],
            encoded.mimeType,
            (mediaIndex) => outputAssetOf?.(providerResult, mediaIndex) ?? null
          )
        : [];
    const assets = persistedAssets.filter(
      (asset): asset is AssetRef => asset !== null
    );
    const assetIds = assets
      .map((asset) => asset.asset_id)
      .filter((assetId): assetId is string => typeof assetId === "string");
    const durableAssetIds = persistedAssets.map(
      (asset) => asset?.asset_id ?? null
    );
    try {
      terminalAttempted = true;
      await terminal?.({
        generationId: id,
        request: req,
        status: "completed",
        output: durableOutputForTerminal(req.capability, providerResult, value),
        receipt,
        assetIds: durableAssetIds
      });
    } catch {
      // Provider success remains authoritative even when durable finalization
      // needs a later recovery attempt.
    }
    emitPrediction(host.context, "completed", req, id, null, undefined, startedAt, {
      origin,
      asset_ids: assetIds,
      receipt
    });
    host.registry.settle(id, {
      status: "completed",
      asset_ids: assetIds,
      receipt
    });
    return value;
    });
    });
  } catch (error) {
    const cause = error instanceof GenerationScopeError ? error.cause : error;
    const receipt =
      error instanceof GenerationScopeError ? error.receipt : null;
    const terminalQueueError = terminalQueueErrorInfo(cause);
    const survivingResults =
      error instanceof GenerationScopeError
        ? terminalQueueError?.providerRequestId
          ? error.providerResults.filter(
              (entry) =>
                entry.providerRequestId !== terminalQueueError.providerRequestId
            )
          : terminalQueueError
            ? []
            : error.providerResults
        : [];
    const providerResult =
      error instanceof GenerationScopeError
        ? survivingResults.length > 0
          ? { __nodetool_attempt_results__: survivingResults }
          : terminalQueueError
            ? undefined
            : error.providerResult
        : undefined;
    const rawMessage = cause instanceof Error ? cause.message : String(cause);
    const message = formatAbortErrorMessage(
      req.provider,
      rawMessage,
      signal.aborted
    );
    if (cause instanceof GenerationAlreadyAcceptedError) {
      if (registeredInRegistry) {
        host.registry.unregister?.(id);
      }
      throw cause;
    }
    const authoritativeTerminal =
      terminalQueueError !== null || isAuthoritativeProviderTerminalError(cause);
    const submissionUnknown = isSubmissionUnknownError(cause);
    const status: PredictionStatus =
      terminalQueueError?.state === "cancelled"
        ? "cancelled"
        : signal.aborted
          ? durableAccepted
            ? "running"
            : "cancelled"
          : durableAccepted && !authoritativeTerminal && !submissionUnknown
            ? "running"
            : "failed";
    if (durableAccepted && !terminalAttempted) {
      try {
        terminalAttempted = true;
        await terminal?.({
          generationId: id,
          request: req,
          status:
            terminalQueueError?.state === "cancelled"
              ? "cancelled"
              : authoritativeTerminal || submissionUnknown
                ? "failed"
                : "recovering",
          output: providerResult,
          error:
            submissionUnknown && !/submission_unknown|submission reply was lost/iu.test(message)
              ? `submission_unknown: ${message}`
              : message,
          receipt,
          assetIds: []
        });
      } catch {
        // Keep the provider outcome visible while durable finalization is
        // retried by the recovery worker.
      }
    }
    if (host.insideAppRun() && !durableAccepted && !terminalAttempted) {
      try {
        terminalAttempted = true;
        await terminal?.({
          generationId: id,
          request: req,
          status: signal.aborted ? "cancelled" : "failed",
          error: message,
          receipt,
          assetIds: []
        });
      } catch {
        // Preserve the provider failure; the live ledger can retry its write.
      }
    }
    emitPrediction(host.context, status, req, id, null, message, startedAt, {
      origin,
      receipt
    });
    host.registry.settle(id, {
      status,
      error: message,
      asset_ids: [],
      receipt
    });
    throw cause;
  }
}

/**
 * Generate music as an encoded audio file (mp3/wav/flac). Mirrors
 * {@link textToSpeechEncoded} for the `text_to_music` capability — the
 * provider returns a fully-encoded audio file rather than streaming PCM.
 */
export async function textToMusic(
  host: GenerationHost,
  req: GenerationRequest
): Promise<EncodedAudioResult> {
  return runEncodedGeneration(host, req, (provider, signal) =>
    provider.textToMusic(textToMusicParams(req, signal))
  );
}

/**
 * Generate a sound effect, one-shot, or loop as an encoded audio file
 * (`text_to_sound`).
 */
export async function textToSound(
  host: GenerationHost,
  req: GenerationRequest
): Promise<EncodedAudioResult> {
  return runEncodedGeneration(host, req, (provider, signal) =>
    provider.textToSound(textToSoundParams(req, signal))
  );
}

/**
 * Rewrite a recording into another one. Mirrors {@link textToMusic} for the
 * `audio_to_audio` capability: the provider hands back an encoded file, and
 * the source bytes ride in `params.audio`.
 */
export async function audioToAudio(
  host: GenerationHost,
  req: GenerationRequest
): Promise<EncodedAudioResult> {
  return runEncodedGeneration(host, req, async (provider) => {
    const params = req.params ?? {};
    const audio = params.audio;
    if (!(audio instanceof Uint8Array) || audio.length === 0) {
      throw new Error("audio_to_audio needs source audio bytes");
    }
    return provider.audioToAudio(audio, {
      model: { id: req.model, name: req.model, provider: req.provider },
      prompt: params.prompt as string | undefined,
      voice: params.voice as string | undefined,
      strength: params.strength as number | undefined,
      seed: params.seed as number | undefined,
      audioFormat: params.audioFormat as string | undefined,
      timeoutSeconds: params.timeout_seconds as number | undefined
    });
  });
}

/**
 * A streaming generation (`generate_messages`, `text_to_speech`): `running`
 * before the first item and one terminal message after the last.
 */
export async function* streamGeneration(
  context: GenerationContext,
  req: GenerationRequest
): AsyncGenerator<ProviderStreamItem | unknown> {
  const id = req.id ?? newGenerationId();
  const startedAt = Date.now();
  const origin = generationOrigin(context, req, req.origin);
  emitPrediction(context, "running", req, id, null, undefined, startedAt, {
    origin
  });
  const streamState = { terminalStatusEmitted: false };
  try {
    const provider = await context.getProvider(req.provider);
    const params = req.params ?? {};

    if (req.capability === "generate_messages") {
      for await (const item of provider.generateMessagesTraced({
        messages: await context.resolveMessageMediaUris(
          (params.messages as Message[]) ?? []
        ),
        model: req.model,
        tools: params.tools as Parameters<
          BaseProvider["generateMessages"]
        >[0]["tools"],
        maxTokens: params.max_tokens as number | undefined,
        temperature: params.temperature as number | undefined,
        topP: params.top_p as number | undefined,
        presencePenalty: params.presence_penalty as number | undefined,
        frequencyPenalty: params.frequency_penalty as number | undefined,
        audio: params.audio as Record<string, unknown> | undefined,
        threadId: params.thread_id as string | undefined
      })) {
        yield item;
      }
    } else if (req.capability === "text_to_speech") {
      for await (const item of provider.textToSpeech({
        text: String(params.text ?? ""),
        model: req.model,
        voice: params.voice as string | undefined,
        speed: params.speed as number | undefined,
        referenceAudio: params.reference_audio as Uint8Array | undefined,
        referenceText: params.reference_text as string | undefined,
        language: params.language as string | undefined,
        instructions: params.instructions as string | undefined
      })) {
        yield item;
      }
    } else {
      throw new Error(`Capability '${req.capability}' is not streamable`);
    }

    emitPrediction(context, "completed", req, id, null, undefined, startedAt, {
      origin,
      asset_ids: []
    });
    streamState.terminalStatusEmitted = true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status: PredictionStatus =
      context.signal.aborted || req.signal?.aborted ? "cancelled" : "failed";
    emitPrediction(context, status, req, id, null, message, startedAt, {
      origin
    });
    streamState.terminalStatusEmitted = true;
    throw error;
  } finally {
    if (!streamState.terminalStatusEmitted) {
      emitPrediction(context, "completed", req, id, null, undefined, startedAt, {
        origin,
        asset_ids: []
      });
    }
  }
}

/** The media buffers a capability result carries, if any. */
function mediaBuffers(output: unknown): Uint8Array[] {
  if (output instanceof Uint8Array) return [output];
  if (
    Array.isArray(output) &&
    output.length > 0 &&
    output.every((item) => item instanceof Uint8Array)
  ) {
    return output as Uint8Array[];
  }
  return [];
}

/** An encoded-audio result (`{data, mimeType}`), or null for anything else. */
function encodedAudioOf(
  value: unknown
): { data: Uint8Array; mimeType?: string } | null {
  if (!isRecord(value)) return null;
  const data = value.data;
  if (!(data instanceof Uint8Array)) return null;
  if (data.length === 0 && !streamedMediaOf(data)) return null;
  const mimeType = value.mimeType;
  return {
    data,
    mimeType: typeof mimeType === "string" ? mimeType : undefined
  };
}

/** What a `completed` prediction message carries as `data`: never bytes. */
function generationResultData(
  capability: ProviderCapability,
  output: unknown
): unknown {
  if (output instanceof Uint8Array) return null;
  if (encodedAudioOf(output)) return null;
  if (Array.isArray(output)) {
    if (output.every((item) => item instanceof Uint8Array)) {
      return { count: output.length };
    }
    if (capability === "segment_image") {
      return output.map((item) => {
        if (!isRecord(item)) return item;
        const { mask: _mask, cutout: _cutout, ...rest } = item;
        return rest;
      });
    }
    if (capability === "generate_embedding") {
      const first = output[0];
      return {
        count: output.length,
        dimensions: Array.isArray(first) ? first.length : null
      };
    }
    return { count: output.length };
  }
  return redactGenerationOutput(output) ?? null;
}

const VIDEO_CAPABILITIES: ReadonlySet<ProviderCapability> = new Set([
  "text_to_video",
  "image_to_video",
  "reference_to_video",
  "video_to_video",
  "extend_video",
  "lip_sync"
]);
const AUDIO_CAPABILITIES: ReadonlySet<ProviderCapability> = new Set([
  "text_to_speech",
  "text_to_music",
  "text_to_sound",
  "music_cover",
  "music_extend",
  "music_inpaint",
  "audio_to_audio",
  "video_to_audio"
]);
const MODEL3D_CAPABILITIES: ReadonlySet<ProviderCapability> = new Set([
  "text_to_3d",
  "image_to_3d"
]);

/** The MIME a generation's bytes carry when the caller stated none. */
function generationMime(
  capability: ProviderCapability,
  bytes: Uint8Array
): string {
  if (VIDEO_CAPABILITIES.has(capability)) return "video/mp4";
  if (AUDIO_CAPABILITIES.has(capability)) return "audio/mpeg";
  if (MODEL3D_CAPABILITIES.has(capability)) return "model/gltf-binary";
  if (capability === "vectorize_image" || capability === "svg_layering") {
    return "image/svg+xml";
  }
  return sniffImageMime(bytes) ?? "image/png";
}

const GENERATION_MIME_EXT: Record<string, string> = {
  "video/mp4": "mp4",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/flac": "flac",
  "audio/ogg": "ogg",
  "model/gltf-binary": "glb",
  "model/gltf+json": "gltf",
  "image/svg+xml": "svg"
};

function extForGenerationMime(mime: string): string {
  if (mime.startsWith("image/") && mime !== "image/svg+xml") {
    return extForImageMime(mime) ?? "bin";
  }
  return GENERATION_MIME_EXT[mime] ?? "bin";
}

function assetRefType(mime: string): AssetRef["type"] {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "asset";
}

/** A short, sortable name fragment for an unnamed generation asset. */
function startedName(id: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${stamp}-${id.slice(0, 8)}`;
}

