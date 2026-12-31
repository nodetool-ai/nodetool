/**
 * Shared generation provider backed by a user's OAuth-connected external MCP
 * server and a reviewed {@link McpServiceProfile}.
 *
 * One class implements media discovery, pure input validation, reference
 * uploads, single-shot submission, durable queue adaptation, transient-tolerant
 * polling with connection reopen, and retried result downloads for every
 * reviewed MCP service profile.
 */

import type { AccountSpendNotice } from "@nodetool-ai/protocol";
import {
  currentBoundMcpServer,
  externalMcpAccessFor,
  type ExpectedMcpConnection,
  type ExternalMcpAccess,
  type ExternalMcpCallResult,
  type ExternalMcpServerInfo
} from "../external-mcp-access.js";
import {
  attachGenerationOutputs,
  prepareGenerationSubmissionAsync,
  recordGenerationProviderResult,
  recordGenerationReceiptAsync,
  type AttachedGenerationOutput
} from "../generation-receipt.js";
import {
  BaseProvider,
  type AccountSpendNoticeProvider,
  type AccountSpendNoticeRequest,
  type ProviderCapability
} from "./base-provider.js";
import { MAX_BACKOFF_MS, sleep } from "./http-transport.js";
import { createDeadlineSignal, isJsonRecord } from "./mcp-http-client.js";
import {
  checkProfileSchemaDrift,
  matchServerForProfile,
  McpProfileRejectionError,
  McpSchemaDriftError,
  McpSubmissionUnknownError,
  McpToolNotAllowedError,
  type McpAccount,
  type McpCatalog,
  type McpGenerationRequest,
  type McpMediaKind,
  type McpObservation,
  type McpOutput,
  type McpPlan,
  type McpPollContext,
  type McpProfileApi,
  type McpServiceProfile,
  type McpSubmission,
  type McpUploadedMedia
} from "./mcp-service-profile.js";
import { httpStatusFromError } from "./provider-error.js";
import {
  ProviderQueueTerminalError,
  type ProviderQueueAdapter,
  type ProviderQueueBinding,
  type ProviderQueueObservation,
  type ProviderQueueSubmission,
  type ProviderQueueWaitOptions
} from "./provider-queue.js";
import {
  downloadResultMedia,
  type ResultDownloadOptions
} from "./result-download.js";
import type {
  EncodedAudioResult,
  ImageModel,
  ImageToImageParams,
  ImageToVideoParams,
  Message,
  Model3D,
  MusicModel,
  ProviderStreamItem,
  ReferenceToVideoInputs,
  ReferenceToVideoParams,
  SoundModel,
  TextToImageParams,
  TextToMusicParams,
  TextToSoundParams,
  TextToSpeechParams,
  TextToVideoParams,
  TTSModel,
  VideoModel
} from "./types.js";

const CATALOG_CACHE_TTL_MS = 10 * 60_000;
const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_TIMEOUT_SECONDS = 1_800;
const DEFAULT_POLL_MAX_TRANSIENT_FAILURES = 5;
const DEFAULT_POLL_TRANSIENT_BACKOFF_MS = 1_000;
const COMPLETE_STATUS_LOCATOR = "__mcp_complete__";

interface EncodedStatusLocator {
  readonly outputKind?: McpMediaKind;
  readonly accountRef?: string | null;
  readonly connectionId?: string | null;
  readonly signInAt?: string;
  readonly rawLocator?: string;
  readonly completeOutputs?: readonly McpOutput[];
}

function generateCompleteRequestId(): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string } };
  if (typeof g.crypto?.randomUUID === "function") {
    return `mcp-complete-${g.crypto.randomUUID()}`;
  }
  return `mcp-complete-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function encodeStatusLocator(locator: EncodedStatusLocator): string {
  return JSON.stringify(locator);
}

function decodeStatusLocator(
  raw: string | undefined
): EncodedStatusLocator {
  if (!raw) return {};
  if (raw === "image" || raw === "video" || raw === "audio") {
    return { outputKind: raw };
  }
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const outputKind =
        parsed.outputKind === "image" ||
        parsed.outputKind === "video" ||
        parsed.outputKind === "audio"
          ? parsed.outputKind
          : undefined;
      const accountRef =
        typeof parsed.accountRef === "string"
          ? parsed.accountRef
          : parsed.accountRef === null
            ? null
            : undefined;
      const connectionId =
        typeof parsed.connectionId === "string"
          ? parsed.connectionId
          : parsed.connectionId === null
            ? null
            : undefined;
      const signInAt =
        typeof parsed.signInAt === "string" && parsed.signInAt.length > 0
          ? parsed.signInAt
          : undefined;
      const rawLocator =
        typeof parsed.rawLocator === "string" ? parsed.rawLocator : undefined;
      const completeOutputs = Array.isArray(parsed.completeOutputs)
        ? (parsed.completeOutputs as McpOutput[])
        : undefined;
      return {
        outputKind,
        accountRef,
        connectionId,
        signInAt,
        rawLocator,
        completeOutputs
      };
    } catch {
      return { rawLocator: raw };
    }
  }
  return { rawLocator: raw };
}

function buildExpectedConnection(
  server: ExternalMcpServerInfo
): ExpectedMcpConnection | undefined {
  if (
    server.connectionId === undefined &&
    server.accountRef === undefined &&
    server.signInAt === undefined
  ) {
    return undefined;
  }
  const expected: {
    connectionId?: string;
    accountRef?: string;
    signInAt?: string;
  } = {};
  if (server.connectionId !== undefined) {
    expected.connectionId = server.connectionId;
  }
  if (server.accountRef !== undefined) {
    expected.accountRef = server.accountRef;
  }
  if (server.signInAt !== undefined) {
    expected.signInAt = server.signInAt;
  }
  return expected;
}

function matchRefreshedOutput(
  original: McpOutput,
  index: number,
  allOriginals: readonly McpOutput[],
  refreshed: readonly McpOutput[]
): McpOutput | null {
  if (original.id) {
    // If the original outputs themselves have duplicate entries for the same id,
    // we cannot unambiguously map each slot after an expired-link refresh (F101).
    const originalMatches = allOriginals.filter(
      (candidate) => candidate.id === original.id
    );
    if (originalMatches.length !== 1) return null;
    const matches = refreshed.filter((candidate) => candidate.id === original.id);
    return matches.length === 1 ? matches[0] : null;
  }
  return index < refreshed.length ? refreshed[index] : null;
}

function markPreSubmissionTerminal(error: unknown): Error {
  const err =
    error instanceof Error ? error : new Error(String(error));
  if (
    !isAbortError(err) &&
    !(err instanceof McpSubmissionUnknownError)
  ) {
    Object.defineProperty(err, "authoritativeProviderTerminal", {
      value: true,
      configurable: true
    });
    Object.defineProperty(err, "authoritativeTerminal", {
      value: true,
      configurable: true
    });
  }
  return err;
}

function toAttachedOutputs(
  outputs: readonly McpResolvedOutput[]
): AttachedGenerationOutput[] {
  return outputs.map((item) => {
    const attached: {
      kind: McpMediaKind;
      bytes: Uint8Array;
      mimeType: string;
      url?: string;
    } = {
      kind: item.output.kind,
      bytes: item.bytes,
      mimeType: item.mimeType
    };
    if (item.output.url) {
      attached.url = item.output.url;
    }
    return attached;
  });
}

interface CatalogCacheEntry {
  readonly at: number;
  readonly userId: string;
  readonly providerId: string;
  readonly connectionKey: string;
  readonly catalog: McpCatalog;
}

const catalogCache = new Map<string, CatalogCacheEntry>();

/**
 * Clear cached MCP generation catalogs (for example on disconnect, reconnect,
 * or scope change). Omit `filter` to clear all entries.
 */
export function clearMcpGenerationCatalogCache(filter?: {
  readonly userId?: string;
  readonly providerId?: string;
  readonly connectionId?: string;
}): void {
  if (!filter) {
    catalogCache.clear();
    return;
  }
  for (const [key, entry] of catalogCache.entries()) {
    if (filter.userId && entry.userId !== filter.userId) continue;
    if (filter.providerId && entry.providerId !== filter.providerId) continue;
    if (filter.connectionId && entry.connectionKey !== filter.connectionId) {
      continue;
    }
    catalogCache.delete(key);
  }
}

export interface McpGenerationProviderOptions {
  _userId: string;
  pollIntervalMs?: number;
  pollMaxTransientFailures?: number;
  pollTransientBackoffMs?: number;
  downloadOptions?: ResultDownloadOptions;
}

export interface McpQueueResult {
  readonly outputs: readonly McpOutput[];
}

export interface McpResolvedOutput {
  readonly output: McpOutput;
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  ) {
    return true;
  }
  return (
    typeof DOMException !== "undefined" &&
    error instanceof DOMException &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

function isAuthOrReconnectError(error: unknown): boolean {
  const status = httpStatusFromError(error);
  if (status === 401 || status === 403) return true;
  const message =
    error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    message.includes("reconnect") ||
    message.includes("insufficient_scope") ||
    message.includes("invalid_grant") ||
    message.includes("unauthorized")
  );
}

function guessOutputMime(output: McpOutput): string {
  if (output.mimeType) return output.mimeType;
  const url = output.url?.toLowerCase() ?? "";
  if (output.kind === "audio") {
    if (url.includes(".wav")) return "audio/wav";
    if (url.includes(".ogg")) return "audio/ogg";
    return "audio/mpeg";
  }
  if (output.kind === "video") {
    return "video/mp4";
  }
  if (url.includes(".jpg") || url.includes(".jpeg")) return "image/jpeg";
  if (url.includes(".webp")) return "image/webp";
  return "image/png";
}

function parseJsonReply(
  service: string,
  displayName: string,
  toolName: string,
  reply: ExternalMcpCallResult
): Record<string, unknown> {
  if (reply.isError) {
    const detail = reply.text.trim();
    throw new McpProfileRejectionError(
      service,
      toolName,
      detail
        ? `${displayName} rejected ${toolName}: ${detail}`
        : `${displayName} rejected ${toolName}. Check the connected account and its credits.`
    );
  }
  let raw: unknown;
  if (reply.structured !== undefined) {
    raw = reply.structured;
  } else {
    try {
      raw = JSON.parse(reply.text);
    } catch {
      throw new Error(
        `${displayName} returned non-JSON response for ${toolName}`
      );
    }
  }
  if (!isJsonRecord(raw)) {
    throw new Error(
      `${displayName} returned unexpected payload for ${toolName}`
    );
  }
  // Return the untouched parsed envelope so profile-specific submit/poll
  // extractors handle rejection flags (`success: false`/`ok: false`), nested
  // error messages, and terminal poll statuses with full context (F64, F86,
  // F93, F101, F109, F110).
  return raw;
}

export class McpGenerationProvider<
  TCatalogMeta = unknown,
  TSubmitPayload = Record<string, unknown>
> extends BaseProvider implements AccountSpendNoticeProvider {
  protected readonly profile: McpServiceProfile<TCatalogMeta, TSubmitPayload>;
  protected readonly userId: string;
  protected readonly api: ExternalMcpAccess;
  private readonly pollIntervalMs: number;
  private readonly pollMaxTransientFailures: number;
  private readonly pollTransientBackoffMs: number;
  private readonly downloadOptions: ResultDownloadOptions;
  private readonly completedQueueOutputs = new Map<
    string,
    readonly McpOutput[]
  >();
  private readonly boundAccounts = new Map<string, string | null>();

  constructor(
    profile: McpServiceProfile<TCatalogMeta, TSubmitPayload>,
    options: McpGenerationProviderOptions | Record<string, unknown>
  ) {
    super(profile.providerId);
    const userId =
      typeof options._userId === "string" ? options._userId.trim() : "";
    if (!userId) {
      throw new Error(
        `${profile.displayName} requires a connected NodeTool session`
      );
    }
    const api = externalMcpAccessFor({ userId });
    if (!api) {
      throw new Error(
        `${profile.displayName} requires a connected NodeTool session`
      );
    }
    this.profile = profile;
    this.userId = userId;
    this.api = api;
    this.pollIntervalMs =
      typeof options.pollIntervalMs === "number" &&
      Number.isFinite(options.pollIntervalMs) &&
      options.pollIntervalMs >= 0
        ? options.pollIntervalMs
        : (profile.defaultPollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    this.pollMaxTransientFailures =
      typeof options.pollMaxTransientFailures === "number" &&
      Number.isFinite(options.pollMaxTransientFailures) &&
      options.pollMaxTransientFailures >= 0
        ? Math.floor(options.pollMaxTransientFailures)
        : DEFAULT_POLL_MAX_TRANSIENT_FAILURES;
    this.pollTransientBackoffMs =
      typeof options.pollTransientBackoffMs === "number" &&
      Number.isFinite(options.pollTransientBackoffMs) &&
      options.pollTransientBackoffMs >= 0
        ? options.pollTransientBackoffMs
        : DEFAULT_POLL_TRANSIENT_BACKOFF_MS;
    this.downloadOptions =
      isJsonRecord(options.downloadOptions)
        ? (options.downloadOptions as ResultDownloadOptions)
        : {};
  }

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return this.profile.contractVerified ? this.profile.capabilities : [];
  }

  override getCapabilities(): ProviderCapability[] {
    return [...this.declaredCapabilities()];
  }

  async generateMessage(
    _args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    throw new Error(`${this.profile.displayName} does not support chat`);
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    throw new Error(`${this.profile.displayName} does not support chat`);
  }

  override async unavailableReason(): Promise<string | null> {
    if (!this.profile.contractVerified) {
      return `${this.profile.displayName} is not ready for generation yet.`;
    }
    const servers = await this.api.servers();
    const server = matchServerForProfile(servers, this.profile);
    if (!server) {
      return `Connect ${this.profile.displayName} to use this model.`;
    }
    if (server.reconnectRequired) {
      return `Reconnect ${this.profile.displayName} to continue.`;
    }
    try {
      const liveTools = await this.api.tools(server.id);
      const drift = checkProfileSchemaDrift(liveTools, this.profile.tools);
      if (!drift.ok) {
        return "This service changed. Update NodeTool.";
      }
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return null;
  }

  /**
   * Build the account spend notice for UI/approval prompts without converting
   * service-native credits to dollars. Implements {@link AccountSpendNoticeProvider}.
   */
  async getAccountSpendNotice(
    options?: AccountSpendNoticeRequest | number,
    signalArg?: AbortSignal
  ): Promise<AccountSpendNotice> {
    const rawCount =
      typeof options === "number" ? options : options?.requestCount;
    const requestCount =
      typeof rawCount === "number" &&
      Number.isFinite(rawCount) &&
      rawCount >= 1
        ? Math.floor(rawCount)
        : 1;
    const estimate =
      typeof options === "object" && options !== null && options.estimate !== undefined
        ? options.estimate
        : null;
    const signal =
      (typeof options === "object" && options !== null
        ? options.signal
        : undefined) ?? signalArg;
    const server = await this.requireMatchedServer();
    let account: McpAccount | null = null;
    if (this.profile.account && this.profile.contractVerified) {
      const liveTools = await this.api.tools(server.id).catch(() => []);
      const profileApi = this.createProfileApi(
        server,
        new Set(liveTools.map((t) => t.name))
      );
      account = await this.profile.account(profileApi, signal).catch(() => null);
    }
    return {
      service: this.profile.service,
      accountLabel: account?.accountLabel ?? server.accountLabel ?? null,
      requestCount,
      estimate,
      balance: account?.balance
        ? { amount: account.balance.amount, unit: account.balance.unit }
        : null
    };
  }

  private async requireMatchedServer(): Promise<ExternalMcpServerInfo> {
    const bound = currentBoundMcpServer();
    if (bound) {
      const matchedBound = matchServerForProfile([bound], this.profile);
      if (!matchedBound) {
        throw markPreSubmissionTerminal(
          new Error(
            `Bound MCP server "${bound.id}" does not match ${this.profile.displayName}.`
          )
        );
      }
      if (matchedBound.reconnectRequired) {
        throw markPreSubmissionTerminal(
          new Error(
            `Reconnect ${this.profile.displayName} in Settings to continue.`
          )
        );
      }
      if (matchedBound.generationEnabled === false) {
        throw markPreSubmissionTerminal(
          new Error(
            `Enable generation for ${this.profile.displayName} in Settings to continue.`
          )
        );
      }
      return matchedBound;
    }

    const servers = await this.api.servers();
    const server = matchServerForProfile(servers, this.profile);
    if (!server) {
      throw markPreSubmissionTerminal(
        new Error(
          `Connect ${this.profile.displayName} (${this.profile.resources[0]}) in Settings to use this model.`
        )
      );
    }
    if (server.reconnectRequired) {
      throw markPreSubmissionTerminal(
        new Error(
          `Reconnect ${this.profile.displayName} in Settings to continue.`
        )
      );
    }
    return server;
  }

  private createProfileApi(
    server: ExternalMcpServerInfo,
    availableTools: ReadonlySet<string> = new Set(Object.keys(this.profile.tools))
  ): McpProfileApi {
    const allowlist = this.profile.tools;
    const service = this.profile.service;
    const displayName = this.profile.displayName;
    const expectedConnection = buildExpectedConnection(server);
    const call = async (
      toolName: string,
      args: Record<string, unknown>,
      signal?: AbortSignal,
      timeoutMs?: number
    ): Promise<ExternalMcpCallResult> => {
      if (!Object.prototype.hasOwnProperty.call(allowlist, toolName)) {
        throw new McpToolNotAllowedError(service, toolName);
      }
      signal?.throwIfAborted();
      const effectiveTimeoutMs = timeoutMs ?? allowlist[toolName]?.timeoutMs;
      if (expectedConnection !== undefined) {
        return this.api.call(
          server.id,
          toolName,
          args,
          signal,
          effectiveTimeoutMs,
          expectedConnection
        );
      }
      return effectiveTimeoutMs !== undefined
        ? this.api.call(server.id, toolName, args, signal, effectiveTimeoutMs)
        : this.api.call(server.id, toolName, args, signal);
    };
    return {
      server,
      availableTools,
      call,
      callJson: async (toolName, args, signal, timeoutMs) => {
        const reply = await call(toolName, args, signal, timeoutMs);
        return parseJsonReply(service, displayName, toolName, reply);
      }
    };
  }

  private async loadVerifiedCatalog(
    signal?: AbortSignal
  ): Promise<{
    server: ExternalMcpServerInfo;
    profileApi: McpProfileApi;
    catalog: McpCatalog<TCatalogMeta>;
  }> {
    if (!this.profile.contractVerified) {
      throw markPreSubmissionTerminal(
        new Error(
          `${this.profile.displayName} contract is not verified yet.`
        )
      );
    }
    const server = await this.requireMatchedServer();
    const liveTools = await this.api.tools(server.id);
    const drift = checkProfileSchemaDrift(liveTools, this.profile.tools);
    if (!drift.ok) {
      throw new McpSchemaDriftError(this.profile.service, drift.reasons);
    }

    const availableTools = new Set(liveTools.map((t) => t.name));
    const connectionKey = server.connectionId ?? server.id;
    const cacheKey = [
      this.userId,
      this.profile.providerId,
      connectionKey,
      server.signInAt ?? "",
      server.accountRef ?? "",
      drift.fingerprint
    ].join("::");
    const cached = catalogCache.get(cacheKey);
    const profileApi = this.createProfileApi(server, availableTools);
    if (cached && Date.now() - cached.at < CATALOG_CACHE_TTL_MS) {
      return {
        server,
        profileApi,
        catalog: cached.catalog as McpCatalog<TCatalogMeta>
      };
    }

    const catalog = await this.profile.catalog(profileApi, signal);
    catalogCache.set(cacheKey, {
      at: Date.now(),
      userId: this.userId,
      providerId: this.profile.providerId,
      connectionKey,
      catalog
    });
    return { server, profileApi, catalog };
  }

  override async getAvailableImageModels(): Promise<ImageModel[]> {
    if (!this.profile.contractVerified) return [];
    const caps = this.profile.capabilities;
    if (!caps.includes("text_to_image") && !caps.includes("image_to_image")) {
      return [];
    }
    const { catalog } = await this.loadVerifiedCatalog();
    return [...(catalog.imageModels ?? [])];
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    if (!this.profile.contractVerified) return [];
    const caps = this.profile.capabilities;
    if (
      !caps.includes("text_to_video") &&
      !caps.includes("image_to_video") &&
      !caps.includes("reference_to_video")
    ) {
      return [];
    }
    const { catalog } = await this.loadVerifiedCatalog();
    return [...(catalog.videoModels ?? [])];
  }

  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    if (!this.profile.contractVerified) return [];
    if (!this.profile.capabilities.includes("text_to_speech")) return [];
    const { catalog } = await this.loadVerifiedCatalog();
    return [...(catalog.ttsModels ?? [])];
  }

  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    if (!this.profile.contractVerified) return [];
    if (!this.profile.capabilities.includes("text_to_music")) return [];
    const { catalog } = await this.loadVerifiedCatalog();
    return [...(catalog.musicModels ?? [])];
  }

  override async getAvailableSoundModels(): Promise<SoundModel[]> {
    if (!this.profile.contractVerified) return [];
    if (!this.profile.capabilities.includes("text_to_sound")) return [];
    const { catalog } = await this.loadVerifiedCatalog();
    return [...(catalog.soundModels ?? [])];
  }

  override async getAvailable3DModels(): Promise<Model3D[]> {
    if (!this.profile.contractVerified) return [];
    const caps = this.profile.capabilities;
    if (!caps.includes("text_to_3d") && !caps.includes("image_to_3d")) {
      return [];
    }
    const { catalog } = await this.loadVerifiedCatalog();
    return [...(catalog.models3D ?? [])];
  }

  private async submitOnce(
    profileApi: McpProfileApi,
    plan: McpPlan<TSubmitPayload>,
    uploads: readonly McpUploadedMedia[],
    deadlineSignal: AbortSignal
  ): Promise<McpSubmission> {
    // Abort before submitting means nothing was sent.
    deadlineSignal.throwIfAborted();
    const toolTimeoutMs =
      plan.timeoutMs ?? this.profile.tools[plan.tool]?.timeoutMs;
    const submitBudget =
      typeof toolTimeoutMs === "number" && toolTimeoutMs > 0
        ? createDeadlineSignal(
            toolTimeoutMs,
            deadlineSignal,
            `${this.profile.displayName} submission timed out`
          )
        : null;
    const submitSignal = submitBudget?.signal ?? deadlineSignal;
    try {
      // Submit once. A retry here could spend the user's credits twice.
      return await this.profile.submit(profileApi, plan, uploads, submitSignal);
    } catch (error) {
      if (
        error instanceof McpProfileRejectionError ||
        error instanceof McpToolNotAllowedError ||
        error instanceof McpSchemaDriftError
      ) {
        throw error;
      }
      throw new McpSubmissionUnknownError(
        this.profile.providerId,
        plan.tool,
        error
      );
    } finally {
      submitBudget?.dispose();
    }
  }

  private async verifyPollAccountIdentity(
    remoteId: string,
    expectedAccountRef?: string | null,
    expectedConnectionId?: string | null,
    expectedSignInAt?: string
  ): Promise<ExternalMcpServerInfo> {
    const refreshedServers = await this.api.servers();
    const matched = matchServerForProfile(refreshedServers, this.profile);
    if (!matched) {
      throw new Error(
        `Reconnect ${this.profile.displayName} to finish this take.`
      );
    }
    if (matched.reconnectRequired) {
      throw new Error(
        `Reconnect ${this.profile.displayName} to finish this take.`
      );
    }
    if (
      expectedConnectionId &&
      matched.connectionId &&
      matched.connectionId !== expectedConnectionId
    ) {
      throw new Error(
        `${this.profile.displayName} connection changed during recovery. Stopped polling job ${remoteId}.`
      );
    }
    if (
      expectedSignInAt !== undefined &&
      matched.signInAt !== undefined &&
      matched.signInAt !== expectedSignInAt
    ) {
      throw new Error(
        `${this.profile.displayName} connection was replaced during recovery. Stopped polling job ${remoteId}.`
      );
    }
    if (
      expectedAccountRef &&
      matched.accountRef !== expectedAccountRef
    ) {
      throw new Error(
        `${this.profile.displayName} account changed during recovery. Stopped polling job ${remoteId}.`
      );
    }
    return matched;
  }

  private async pollUntilTerminal(
    server: ExternalMcpServerInfo,
    remoteId: string,
    pollContext: McpPollContext,
    deadlineSignal: AbortSignal,
    options?: {
      readonly expectedAccountRef?: string | null;
      readonly expectedConnectionId?: string | null;
      readonly expectedSignInAt?: string;
      readonly pollIntervalMs?: number;
      readonly onUpdate?: (obs: McpObservation) => void;
    }
  ): Promise<McpObservation> {
    const intervalMs = options?.pollIntervalMs ?? this.pollIntervalMs;
    let activeServer = server;
    let profileApi = this.createProfileApi(activeServer);
    let consecutiveTransient = 0;

    while (!deadlineSignal.aborted) {
      // Validate the bound account/connection/signInAt on every poll iteration (F71, F87).
      if (
        options?.expectedAccountRef ||
        options?.expectedConnectionId ||
        options?.expectedSignInAt !== undefined
      ) {
        activeServer = await this.verifyPollAccountIdentity(
          remoteId,
          options.expectedAccountRef,
          options.expectedConnectionId,
          options.expectedSignInAt
        );
        profileApi = this.createProfileApi(activeServer);
      }

      let observation: McpObservation;
      try {
        observation = await this.profile.poll(
          profileApi,
          remoteId,
          pollContext,
          deadlineSignal
        );
        consecutiveTransient = 0;
      } catch (error) {
        if (
          isAbortError(error, deadlineSignal) ||
          error instanceof ProviderQueueTerminalError ||
          error instanceof McpSchemaDriftError ||
          error instanceof McpToolNotAllowedError ||
          error instanceof McpProfileRejectionError ||
          isAuthOrReconnectError(error)
        ) {
          throw error;
        }
        consecutiveTransient += 1;
        if (consecutiveTransient > this.pollMaxTransientFailures) {
          throw error;
        }
        // Recover an evicted pooled connection before retrying this read-only poll.
        if (typeof this.api.reopen === "function") {
          await this.api.reopen(activeServer.id).catch(() => undefined);
        }
        activeServer = await this.verifyPollAccountIdentity(
          remoteId,
          options?.expectedAccountRef,
          options?.expectedConnectionId,
          options?.expectedSignInAt
        );
        profileApi = this.createProfileApi(activeServer);
        const backoffMs = Math.min(
          this.pollTransientBackoffMs * 2 ** (consecutiveTransient - 1),
          MAX_BACKOFF_MS
        );
        if (backoffMs > 0) {
          await sleep(backoffMs, deadlineSignal);
        }
        continue;
      }

      options?.onUpdate?.(observation);

      if (observation.state === "succeeded") {
        return observation;
      }
      if (
        observation.state === "failed" ||
        observation.state === "cancelled"
      ) {
        throw new ProviderQueueTerminalError(
          this.profile.providerId,
          remoteId,
          observation.state,
          {
            provider: this.profile.providerId,
            endpoint: pollContext.statusLocator ?? "poll",
            providerRequestId: remoteId,
            state: observation.state,
            error: observation.error,
            rawStatus: observation.raw
          }
        );
      }

      if (intervalMs > 0) {
        await sleep(intervalMs, deadlineSignal);
      }
    }

    throw new Error(
      `${this.profile.displayName} timeout. Check task ${remoteId} before retrying.`
    );
  }

  private async downloadOutputs(
    profileApi: McpProfileApi,
    outputs: readonly McpOutput[],
    deadlineSignal: AbortSignal,
    recovery?: {
      readonly remoteId: string;
      readonly pollContext: McpPollContext;
    }
  ): Promise<McpResolvedOutput[]> {
    if (outputs.length === 0) {
      throw new Error(
        `${this.profile.displayName} completed without returning any outputs`
      );
    }
    const resolved: McpResolvedOutput[] = [];
    let refreshedOutputs: readonly McpOutput[] | null = null;

    for (let index = 0; index < outputs.length; index++) {
      const original = outputs[index];
      let output: McpOutput;
      if (refreshedOutputs !== null) {
        const matched = matchRefreshedOutput(
          original,
          index,
          outputs,
          refreshedOutputs
        );
        if (!matched) {
          throw new Error(
            `${this.profile.displayName} variation ${index + 1} was missing or ambiguous in refreshed outputs`
          );
        }
        output = matched;
      } else {
        output = original;
      }
      if (output.bytes) {
        resolved.push({
          output,
          bytes: output.bytes,
          mimeType: guessOutputMime(output)
        });
        continue;
      }
      if (!output.url) {
        throw new Error(
          `${this.profile.displayName} output ${index} had neither bytes nor a URL`
        );
      }

      const slot = { index, count: outputs.length };
      try {
        const bytes = await downloadResultMedia(output.url, {
          ...this.downloadOptions,
          signal: deadlineSignal,
          label: this.profile.displayName,
          slot
        });
        resolved.push({
          output,
          bytes,
          mimeType: guessOutputMime(output)
        });
      } catch (error) {
        const status = httpStatusFromError(error);
        const linkExpired = status === 403 || status === 410;
        if (!linkExpired || !recovery || refreshedOutputs !== null) {
          throw error;
        }
        // Signed result link expired; re-poll once for a fresh link.
        const freshObs = await this.profile.poll(
          profileApi,
          recovery.remoteId,
          recovery.pollContext,
          deadlineSignal
        );
        // Surface authoritative terminal failed/cancelled states cleanly (F103).
        if (freshObs.state === "failed" || freshObs.state === "cancelled") {
          throw new ProviderQueueTerminalError(
            this.profile.providerId,
            recovery.remoteId,
            freshObs.state,
            {
              provider: this.profile.providerId,
              endpoint: recovery.pollContext.statusLocator ?? "poll",
              providerRequestId: recovery.remoteId,
              state: freshObs.state,
              error: freshObs.error,
              rawStatus: freshObs.raw
            }
          );
        }
        refreshedOutputs = freshObs.outputs ?? [];
        const freshOutput = matchRefreshedOutput(
          original,
          index,
          outputs,
          refreshedOutputs
        );
        if (!freshOutput || (!freshOutput.url && !freshOutput.bytes)) {
          throw new Error(
            `${this.profile.displayName} variation ${index + 1} expired and was missing or ambiguous in refreshed outputs`
          );
        }
        const bytes = freshOutput.bytes
          ? freshOutput.bytes
          : await downloadResultMedia(freshOutput.url!, {
              ...this.downloadOptions,
              signal: deadlineSignal,
              label: this.profile.displayName,
              slot
            });
        resolved.push({
          output: freshOutput,
          bytes,
          mimeType: guessOutputMime(freshOutput)
        });
      }
    }

    return resolved;
  }

  /**
   * Execute a generation request end-to-end and return every variation the
   * service produced (per D8, all paid variations are preserved).
   */
  async runGenerationWithOutputs(
    request: McpGenerationRequest
  ): Promise<McpResolvedOutput[]> {
    if (!this.declaredCapabilities().includes(request.task)) {
      throw new Error(
        `${this.profile.displayName} does not support ${request.task}`
      );
    }

    const timeoutSeconds =
      request.timeoutSeconds ??
      this.profile.defaultTimeoutSeconds ??
      DEFAULT_TIMEOUT_SECONDS;
    const deadline = createDeadlineSignal(
      Math.max(1, timeoutSeconds) * 1000,
      request.signal,
      `${this.profile.displayName} generation timed out`
    );

    try {
      // Pre-submission discovery/schema checks happen before any billable tool
      // call; failures here are authoritative terminal with zero submissions (F64).
      let server: ExternalMcpServerInfo;
      let profileApi: McpProfileApi;
      let catalog: McpCatalog<TCatalogMeta>;
      try {
        ({ server, profileApi, catalog } = await this.loadVerifiedCatalog(
          deadline.signal
        ));
      } catch (error) {
        throw markPreSubmissionTerminal(error);
      }

      // Pure validation before any upload or spend; failures here are
      // authoritative terminal (zero billable submissions occurred).
      let plan: McpPlan<TSubmitPayload>;
      try {
        plan = this.profile.plan(request, catalog);
      } catch (error) {
        throw markPreSubmissionTerminal(error);
      }

      // Upload references (failures here spend nothing and are terminal).
      const uploaded: McpUploadedMedia[] = [];
      try {
        for (const ref of plan.uploads ?? []) {
          if (!this.profile.upload) {
            throw new Error(
              `${this.profile.displayName} does not implement reference uploads`
            );
          }
          uploaded.push(
            await this.profile.upload(profileApi, ref, deadline.signal)
          );
        }
      } catch (error) {
        throw markPreSubmissionTerminal(error);
      }

      // Notify durable host to pre-allocate an independent attempt row BEFORE
      // sending the billable submission RPC (F89).
      await prepareGenerationSubmissionAsync();

      // Single submission (never retried automatically).
      const submission = await this.submitOnce(
        profileApi,
        plan,
        uploaded,
        deadline.signal
      );

      if (submission.kind === "complete") {
        const completeId =
          submission.remoteId ?? generateCompleteRequestId();
        const locatorPayload: {
          -readonly [K in keyof EncodedStatusLocator]: EncodedStatusLocator[K];
        } = {
          outputKind: plan.outputKind,
          accountRef: server.accountRef ?? null,
          connectionId: server.connectionId ?? server.id,
          rawLocator: COMPLETE_STATUS_LOCATOR,
          completeOutputs: submission.outputs
        };
        if (server.signInAt !== undefined) {
          locatorPayload.signInAt = server.signInAt;
        }
        const statusLocator = encodeStatusLocator(locatorPayload);
        // Bind `completeId` BEFORE recording provider result so an immediate
        // sibling never overwrites an earlier async job's result (F90).
        await recordGenerationReceiptAsync(
          { provider_request_id: completeId },
          {
            provider: this.profile.providerId,
            endpoint: plan.tool,
            providerRequestId: completeId,
            statusLocator,
            providerAccountRef: server.accountRef ?? null,
            connectionId: server.connectionId ?? server.id,
            bound: true
          }
        );
        recordGenerationProviderResult(
          {
            kind: "complete",
            outputs: submission.outputs
          },
          completeId
        );
        return await this.downloadOutputs(
          profileApi,
          submission.outputs,
          deadline.signal
        );
      }

      const pendingLocatorPayload: {
        -readonly [K in keyof EncodedStatusLocator]: EncodedStatusLocator[K];
      } = {
        outputKind: plan.outputKind,
        accountRef: server.accountRef ?? null,
        connectionId: server.connectionId ?? server.id
      };
      if (server.signInAt !== undefined) {
        pendingLocatorPayload.signInAt = server.signInAt;
      }
      if (submission.statusLocator) {
        pendingLocatorPayload.rawLocator = submission.statusLocator;
      }
      const encodedLocator = encodeStatusLocator(pendingLocatorPayload);
      // Bind remote id + locator synchronously BEFORE the first poll (F62, F79).
      await recordGenerationReceiptAsync(
        { provider_request_id: submission.remoteId },
        {
          provider: this.profile.providerId,
          endpoint: plan.tool,
          providerRequestId: submission.remoteId,
          statusLocator: encodedLocator,
          cancelLocator: submission.cancelLocator,
          providerAccountRef: server.accountRef ?? null,
          connectionId: server.connectionId ?? server.id,
          bound: true
        }
      );
      const pollContext: McpPollContext = {
        outputKind: plan.outputKind,
        statusLocator: encodedLocator
      };
      const terminal = await this.pollUntilTerminal(
        server,
        submission.remoteId,
        pollContext,
        deadline.signal,
        {
          expectedAccountRef: server.accountRef ?? null,
          expectedConnectionId: server.connectionId ?? null,
          expectedSignInAt: server.signInAt
        }
      );
      // Record canonical normalized `{ outputs }` (matching queue recovery shape)
      // explicitly scoped to `submission.remoteId` (F88, F90).
      recordGenerationProviderResult(
        { outputs: terminal.outputs ?? [] },
        submission.remoteId
      );
      return await this.downloadOutputs(
        profileApi,
        terminal.outputs ?? [],
        deadline.signal,
        { remoteId: submission.remoteId, pollContext }
      );
    } finally {
      deadline.dispose();
    }
  }

  /**
   * Expose a {@link ProviderQueueAdapter} for durable generation lifecycle and
   * crash-recovery workers.
   */
  createQueueAdapter(): ProviderQueueAdapter<
    McpGenerationRequest,
    McpQueueResult
  > {
    return {
      provider: this.profile.providerId,
      submit: async (
        input: McpGenerationRequest
      ): Promise<ProviderQueueSubmission> => {
        if (!this.declaredCapabilities().includes(input.task)) {
          throw new Error(
            `${this.profile.displayName} does not support ${input.task}`
          );
        }
        const timeoutSeconds =
          input.timeoutSeconds ??
          this.profile.defaultTimeoutSeconds ??
          DEFAULT_TIMEOUT_SECONDS;
        const deadline = createDeadlineSignal(
          Math.max(1, timeoutSeconds) * 1000,
          input.signal,
          `${this.profile.displayName} submission timed out`
        );
        try {
          let server: ExternalMcpServerInfo;
          let profileApi: McpProfileApi;
          let catalog: McpCatalog<TCatalogMeta>;
          try {
            ({ server, profileApi, catalog } = await this.loadVerifiedCatalog(
              deadline.signal
            ));
          } catch (error) {
            throw markPreSubmissionTerminal(error);
          }
          let plan: McpPlan<TSubmitPayload>;
          try {
            plan = this.profile.plan(input, catalog);
          } catch (error) {
            throw markPreSubmissionTerminal(error);
          }
          const uploaded: McpUploadedMedia[] = [];
          try {
            for (const ref of plan.uploads ?? []) {
              if (!this.profile.upload) {
                throw new Error(
                  `${this.profile.displayName} does not implement reference uploads`
                );
              }
              uploaded.push(
                await this.profile.upload(profileApi, ref, deadline.signal)
              );
            }
          } catch (error) {
            throw markPreSubmissionTerminal(error);
          }
          await prepareGenerationSubmissionAsync();
          const submission = await this.submitOnce(
            profileApi,
            plan,
            uploaded,
            deadline.signal
          );
          if (submission.kind === "complete") {
            const id =
              submission.remoteId ?? generateCompleteRequestId();
            this.completedQueueOutputs.set(id, submission.outputs);
            this.boundAccounts.set(id, server.accountRef ?? null);
            const completeLocatorPayload: {
              -readonly [K in keyof EncodedStatusLocator]: EncodedStatusLocator[K];
            } = {
              outputKind: plan.outputKind,
              accountRef: server.accountRef ?? null,
              connectionId: server.connectionId ?? server.id,
              rawLocator: COMPLETE_STATUS_LOCATOR,
              completeOutputs: submission.outputs
            };
            if (server.signInAt !== undefined) {
              completeLocatorPayload.signInAt = server.signInAt;
            }
            return {
              provider: this.profile.providerId,
              endpoint: plan.tool,
              providerRequestId: id,
              statusLocator: encodeStatusLocator(completeLocatorPayload)
            };
          }
          this.boundAccounts.set(
            submission.remoteId,
            server.accountRef ?? null
          );
          const pendingLocatorPayload: {
            -readonly [K in keyof EncodedStatusLocator]: EncodedStatusLocator[K];
          } = {
            outputKind: plan.outputKind,
            accountRef: server.accountRef ?? null,
            connectionId: server.connectionId ?? server.id
          };
          if (server.signInAt !== undefined) {
            pendingLocatorPayload.signInAt = server.signInAt;
          }
          if (submission.statusLocator) {
            pendingLocatorPayload.rawLocator = submission.statusLocator;
          }
          return {
            provider: this.profile.providerId,
            endpoint: plan.tool,
            providerRequestId: submission.remoteId,
            statusLocator: encodeStatusLocator(pendingLocatorPayload),
            cancelLocator: submission.cancelLocator
          };
        } finally {
          deadline.dispose();
        }
      },

      bind: async (
        submission: ProviderQueueSubmission
      ): Promise<ProviderQueueBinding> => ({
        ...submission,
        bound: true
      }),

      wait: async (
        binding: ProviderQueueBinding,
        options?: ProviderQueueWaitOptions
      ): Promise<ProviderQueueObservation<McpQueueResult>> => {
        const decoded = decodeStatusLocator(binding.statusLocator);
        if (
          binding.statusLocator === COMPLETE_STATUS_LOCATOR ||
          decoded.rawLocator === COMPLETE_STATUS_LOCATOR
        ) {
          const outputs =
            this.completedQueueOutputs.get(binding.providerRequestId) ??
            decoded.completeOutputs;
          this.completedQueueOutputs.delete(binding.providerRequestId);
          this.boundAccounts.delete(binding.providerRequestId);
          if (outputs) {
            return {
              provider: binding.provider,
              endpoint: binding.endpoint,
              providerRequestId: binding.providerRequestId,
              state: "succeeded",
              result: { outputs }
            };
          }
        }

        const server = await this.requireMatchedServer();
        const expectedAccountRef =
          this.boundAccounts.get(binding.providerRequestId) ??
          decoded.accountRef;
        const expectedConnectionId = decoded.connectionId ?? null;
        const expectedSignInAt = decoded.signInAt;
        if (
          expectedConnectionId &&
          server.connectionId &&
          server.connectionId !== expectedConnectionId
        ) {
          throw new Error(
            `${this.profile.displayName} connection changed. Refusing to poll job ${binding.providerRequestId} with another connection.`
          );
        }
        if (
          expectedSignInAt !== undefined &&
          server.signInAt !== undefined &&
          server.signInAt !== expectedSignInAt
        ) {
          throw new Error(
            `${this.profile.displayName} connection was replaced. Refusing to poll job ${binding.providerRequestId}.`
          );
        }
        if (
          expectedAccountRef &&
          server.accountRef !== expectedAccountRef
        ) {
          throw new Error(
            `${this.profile.displayName} account changed. Refusing to poll job ${binding.providerRequestId} with another account.`
          );
        }

        const timeoutMs =
          (this.profile.defaultTimeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) *
          1000;
        const deadline = createDeadlineSignal(
          timeoutMs,
          options?.signal,
          `${this.profile.displayName} timeout. Check task ${binding.providerRequestId} before retrying.`
        );
        try {
          const outputKind: McpMediaKind | undefined = decoded.outputKind;
          const terminal = await this.pollUntilTerminal(
            server,
            binding.providerRequestId,
            {
              outputKind,
              statusLocator: binding.statusLocator
            },
            deadline.signal,
            {
              expectedAccountRef: expectedAccountRef ?? server.accountRef ?? null,
              expectedConnectionId,
              expectedSignInAt,
              pollIntervalMs: options?.pollIntervalMs,
              onUpdate: options?.onUpdate
                ? (obs) =>
                    options.onUpdate?.({
                      provider: binding.provider,
                      endpoint: binding.endpoint,
                      providerRequestId: binding.providerRequestId,
                      state: obs.state,
                      error: obs.error,
                      rawStatus: obs.raw
                    })
                : undefined
            }
          );
          this.boundAccounts.delete(binding.providerRequestId);
          return {
            provider: binding.provider,
            endpoint: binding.endpoint,
            providerRequestId: binding.providerRequestId,
            state: "succeeded",
            result: { outputs: terminal.outputs ?? [] },
            rawStatus: terminal.raw
          };
        } finally {
          deadline.dispose();
        }
      },

      cancel: async (
        binding: ProviderQueueBinding,
        options?: { readonly signal?: AbortSignal }
      ): Promise<void> => {
        if (!this.profile.supportsCancel || !this.profile.cancel) return;
        const server = await this.requireMatchedServer();
        const profileApi = this.createProfileApi(server);
        await this.profile.cancel(
          profileApi,
          binding.providerRequestId,
          options?.signal
        );
      }
    };
  }

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    const outputs = await this.runGenerationWithOutputs({
      task: "text_to_image",
      modelId: params.model.id,
      prompt: params.prompt,
      negativePrompt: params.negativePrompt ?? undefined,
      aspectRatio: params.aspectRatio ?? undefined,
      resolution: params.resolution ?? undefined,
      signal: params.signal
    });
    return attachGenerationOutputs(outputs[0].bytes, toAttachedOutputs(outputs));
  }

  override async imageToImage(
    images: Uint8Array[],
    params: ImageToImageParams
  ): Promise<Uint8Array> {
    const outputs = await this.runGenerationWithOutputs({
      task: "image_to_image",
      modelId: params.model.id,
      prompt: params.prompt,
      negativePrompt: params.negativePrompt ?? undefined,
      aspectRatio: params.aspectRatio ?? undefined,
      resolution: params.resolution ?? undefined,
      images,
      signal: params.signal
    });
    return attachGenerationOutputs(outputs[0].bytes, toAttachedOutputs(outputs));
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    const outputs = await this.runGenerationWithOutputs({
      task: "text_to_video",
      modelId: params.model.id,
      prompt: params.prompt,
      negativePrompt: params.negativePrompt ?? undefined,
      aspectRatio: params.aspectRatio ?? undefined,
      resolution: params.resolution ?? undefined,
      durationSeconds: params.durationSeconds ?? undefined,
      timeoutSeconds: params.timeoutSeconds ?? undefined,
      signal: params.signal
    });
    return attachGenerationOutputs(outputs[0].bytes, toAttachedOutputs(outputs));
  }

  override async imageToVideo(
    image: Uint8Array,
    params: ImageToVideoParams
  ): Promise<Uint8Array> {
    const outputs = await this.runGenerationWithOutputs({
      task: "image_to_video",
      modelId: params.model.id,
      prompt: params.prompt ?? undefined,
      negativePrompt: params.negativePrompt ?? undefined,
      aspectRatio: params.aspectRatio ?? undefined,
      resolution: params.resolution ?? undefined,
      durationSeconds: params.durationSeconds ?? undefined,
      images: params.endImage?.length ? [image, params.endImage] : [image],
      timeoutSeconds: params.timeoutSeconds ?? undefined,
      signal: params.signal
    });
    return attachGenerationOutputs(outputs[0].bytes, toAttachedOutputs(outputs));
  }

  override async referenceToVideo(
    refs: ReferenceToVideoInputs,
    params: ReferenceToVideoParams
  ): Promise<Uint8Array> {
    const outputs = await this.runGenerationWithOutputs({
      task: "reference_to_video",
      modelId: params.model.id,
      prompt: params.prompt,
      negativePrompt: params.negativePrompt ?? undefined,
      aspectRatio: params.aspectRatio ?? undefined,
      resolution: params.resolution ?? undefined,
      durationSeconds: params.durationSeconds ?? undefined,
      images: refs.images,
      videos: refs.videos,
      audios: refs.audios,
      timeoutSeconds: params.timeoutSeconds ?? undefined,
      signal: params.signal
    });
    return attachGenerationOutputs(outputs[0].bytes, toAttachedOutputs(outputs));
  }

  override async textToSpeechEncoded(
    params: TextToSpeechParams
  ): Promise<EncodedAudioResult> {
    const outputs = await this.runGenerationWithOutputs({
      task: "text_to_speech",
      modelId: params.model,
      prompt: params.text,
      voice: params.voice ?? undefined,
      signal: params.signal
    });
    return {
      data: attachGenerationOutputs(outputs[0].bytes, toAttachedOutputs(outputs)),
      mimeType: outputs[0].mimeType
    };
  }

  override async textToMusic(
    params: TextToMusicParams
  ): Promise<EncodedAudioResult> {
    const outputs = await this.runGenerationWithOutputs({
      task: "text_to_music",
      modelId: params.model.id,
      prompt: params.prompt,
      durationSeconds: params.durationSeconds ?? undefined,
      timeoutSeconds: params.timeoutSeconds ?? undefined,
      signal: params.signal
    });
    return {
      data: attachGenerationOutputs(outputs[0].bytes, toAttachedOutputs(outputs)),
      mimeType: outputs[0].mimeType
    };
  }

  override async textToSound(
    params: TextToSoundParams
  ): Promise<EncodedAudioResult> {
    const outputs = await this.runGenerationWithOutputs({
      task: "text_to_sound",
      modelId: params.model.id,
      prompt: params.prompt,
      durationSeconds: params.durationSeconds ?? undefined,
      timeoutSeconds: params.timeoutSeconds ?? undefined,
      signal: params.signal
    });
    return {
      data: attachGenerationOutputs(outputs[0].bytes, toAttachedOutputs(outputs)),
      mimeType: outputs[0].mimeType
    };
  }
}
