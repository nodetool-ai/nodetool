import { stringifyTraceContent } from "../run-trace-serialization.js";
import { tracedProviderLoop, tracedToolCall, beginProviderRound, providerRoundContext, traceContentAllowed, messageTraceContent, traceTextContent } from "./loop-tracing.js";
import type {
  ASRModel,
  EmbeddingModel,
  ImageModel,
  ImageTo3DParams,
  ImageToImageParams,
  InpaintingParams,
  ImageToVideoParams,
  ReferenceToVideoInputs,
  ReferenceToVideoParams,
  LanguageModel,
  LipSyncParams,
  InterpolateVideoParams,
  Message,
  MessageContent,
  Model3D,
  MusicModel,
  AudioToAudioModel,
  AudioToAudioParams,
  ProviderId,
  ProviderSession,
  ProviderStop,
  ProviderStreamItem,
  ProviderThinkingConfig,
  ProviderEffort,
  ProviderTool,
  ProviderSkill,
  ProviderToolResult,
  EncodedAudioResult,
  TextToMusicParams,
  MusicCoverParams,
  MusicExtendParams,
  MusicInpaintParams,
  SoundModel,
  StemSeparationParams,
  StemSeparationResult,
  TextToSoundParams,
  TextToSpeechParams,
  RelightImageParams,
  RemoveBackgroundParams,
  EstimateDepthParams,
  RerankModel,
  RerankParams,
  RerankResult,
  SegmentImageParams,
  ImageSegmentationMask,
  StreamingAudioChunk,
  TextTo3DParams,
  TextToImageParams,
  TextToVideoParams,
  ToolCall,
  TTSModel,
  OutpaintImageParams,
  OutpaintVideoParams,
  UpscaleImageParams,
  UpscaleVideoParams,
  MatteVideoParams,
  VectorizeImageParams,
  SvgLayeringParams,
  SvgLayeringResult,
  VideoToImageParams,
  LayerDecompositionParams,
  DensePerceptionParams,
  DensePerceptionResult,
  VideoModel,
  VideoToVideoParams,
  ExtendVideoParams
} from "./types.js";
import {
  isProviderSessionUpdate,
  isProviderMessageEvent,
  isProviderStop,
  isProviderToolErrorResult,
  PROVIDER_STOP_ABORTED
} from "./types.js";
import type {
  ProviderGeneration,
  ProviderGenerationLookup,
  ProviderGenerationPage,
  ProviderGenerationQuery
} from "./provider-generations.js";
import { ProviderGenerationsUnsupportedError } from "./provider-generations.js";
import type { VideoToAudioParams } from "./video-to-audio.js";
import type { ObjectTrackingParams, ObjectTrackingResult } from "./object-tracking.js";
import { CostCalculator } from "#cost-calculator";
import type { UsageInfo } from "./cost-calculator.js";
import { getTracer } from "../telemetry.js";
import {
  withUsageCapture,
  withModalityCapture,
  setLastUsage,
  setLastRequest,
  consumeLastUsage,
  peekLastUsage,
  peekLastRequest,
  createUsageSlot,
  withSpan,
  withSpanGen,
  type LlmUsage
} from "../tracing-helpers.js";
import type {
  RunBudget,
  TurnBudget,
  TurnReservationHandle
} from "../turn-budget.js";
import { isRunBudget } from "../turn-budget.js";
import { estimatePromptTokens, withEstimateMargin } from "../token-counter.js";
import { fetchExternalMedia } from "../external-media-fetch.js";
import {
  CLOUD_PROFILE_ENV,
  NODE_ENV_VAR,
  isCallable,
  isCloudProfileActive,
  isObjectLike,
  isRecord,
  isString,
  type AccountSpendNotice
} from "@nodetool-ai/protocol/guest";
import { logProviderRequestFailure } from "./provider-request-log.js";
import {
  annotateProviderError,
  getErrorBillingCredential,
  markContextExceeded
} from "./provider-error.js";
import {
  buildProviderCallFailure,
  providerFailureKind,
  type ProviderCallFailureInput
} from "./provider-call-failure.js";
import {
  creditAccountFor,
  markProviderCreditExhausted,
  readProviderCredit,
  type CreditAccount,
  type ProviderCredit,
  type ReadProviderCreditOptions
} from "./provider-credits.js";
import { applyEntityReferences } from "./entity-references.js";
import {
  expandVideoContentAsFrames,
  videoFrameFallbackEnabled
} from "./video-frame-fallback.js";
import type { Span } from "@opentelemetry/api";
import { SpanStatusCode, context, trace } from "@opentelemetry/api";
import { createLogger, getDefaultAssetsPath } from "@nodetool-ai/config";

const log = createLogger("nodetool.runtime.provider");

/** Options for {@link AccountSpendNoticeProvider.getAccountSpendNotice}. */
export interface AccountSpendNoticeRequest {
  readonly requestCount?: number;
  readonly model?: string;
  readonly userId?: string;
  readonly estimate?: { readonly amount: number; readonly unit: string } | null;
  readonly signal?: AbortSignal;
}

/**
 * Shared contract for account-billed providers (such as MCP generation
 * providers) that report a service-native spend notice before dispatch and
 * account credit balance in Settings.
 */
export interface AccountSpendNoticeProvider {
  getAccountSpendNotice(
    options?: AccountSpendNoticeRequest
  ): Promise<AccountSpendNotice | null>;
}

/** Narrow a provider instance that implements {@link AccountSpendNoticeProvider}. */
export function isAccountSpendNoticeProvider(
  provider: unknown
): provider is AccountSpendNoticeProvider {
  return (
    typeof provider === "object" &&
    provider !== null &&
    typeof (provider as { getAccountSpendNotice?: unknown })
      .getAccountSpendNotice === "function"
  );
}

/**
 * Split the `turnBudget` argument into the run-level bounds (when the caller
 * passed a {@link RunBudget}) and the per-turn admission object every loop
 * reserves against. One argument serves both, so callers holding only a bare
 * {@link TurnBudget} — the supervisor — keep working unchanged.
 *
 * A free function rather than a method: `generateLoop` is called unbound on
 * duck-typed test providers (`BaseProvider.prototype.generateLoop.call(mock)`),
 * where `this` has no class methods.
 */
export function resolveTurnBudget(
  budget: TurnBudget | RunBudget | undefined
): { runBudget: RunBudget | null; turnBudget: TurnBudget | undefined } {
  if (isRunBudget(budget)) {
    return { runBudget: budget, turnBudget: budget.turns };
  }
  return { runBudget: null, turnBudget: budget };
}

/**
 * The stop item for a refused turn. A {@link RunBudget} says which ceiling
 * refused it; a bare {@link TurnBudget} only knows that one did.
 */
export function budgetStopItem(runBudget: RunBudget | null): ProviderStop {
  const exhausted = runBudget?.exhausted ?? null;
  return {
    type: "stop",
    reason: exhausted?.kind === "deadline" ? "deadline" : "budget",
    detail: exhausted?.detail ?? "the turn budget refused the next model turn"
  };
}

/**
 * Collapse a tool result to plain text. Used by string-only tool channels (the
 * legacy inline callback, the Claude Agent SDK's MCP tools) when a tool returns
 * {@link MessageContent} blocks they can't render — keep the text, drop images.
 */
export function toolResultToText(result: string | MessageContent[]): string {
  if (isString(result)) return result;
  const text = result
    .filter(
      (c): c is MessageContent & { type: "text"; text: string } =>
        c.type === "text"
    )
    .map((c) => c.text)
    .join("\n");
  return text || "[image result]";
}

/**
 * Split a tool result into the text that belongs in the `role:"tool"` message
 * and, when the result carries images, a follow-up `role:"user"` message that
 * actually carries the pixels.
 *
 * Most providers cannot render an image inside a tool-result message — OpenAI
 * stringifies it to a base64 *text* blob (massive token blowup, and the model
 * never sees an image). An image content block is only honored on a user (or
 * assistant) message, so image-bearing tool results must ride a user message.
 * Returns `imageMessage: null` for plain (text/no-image) results.
 */
export type ToolResultSplit = {
  toolContent: string | MessageContent[];
  imageMessage: Message | null;
};

export function splitToolResultImages(
  result: string | MessageContent[]
): ToolResultSplit {
  if (isString(result)) {
    return { toolContent: result, imageMessage: null };
  }
  const images = result.filter((c) => c.type === "image_url");
  if (images.length === 0) {
    return { toolContent: result, imageMessage: null };
  }
  const texts = result.filter(
    (c): c is MessageContent & { type: "text"; text: string } =>
      c.type === "text"
  );
  const note =
    texts.map((c) => c.text).join("\n") ||
    "Returned an image, shown in the next message.";
  return {
    toolContent: note,
    imageMessage: { role: "user", content: [...texts, ...images] }
  };
}

/**
 * Capability names a provider can expose. These correspond to the `capability`
 * strings consumed by client-side filters like `useImageModelProviders`,
 * `useTTSProviders`, etc.
 */
/** One image to embed: encoded bytes (PNG, JPEG, WebP) and their MIME type. */
export interface EmbeddingImage {
  data: Uint8Array;
  mimeType?: string;
}

export type ProviderCapability =
  | "generate_message"
  | "generate_messages"
  | "text_to_image"
  | "image_to_image"
  | "inpainting"
  | "outpaint_image"
  | "upscale_image"
  | "remove_background"
  | "relight_image"
  | "segment_image"
  | "vectorize_image"
  | "estimate_depth"
  | "svg_layering"
  | "video_to_image"
  | "layer_decomposition"
  | "dense_perception"
  | "text_to_video"
  | "image_to_video"
  | "reference_to_video"
  | "video_to_video"
  | "extend_video"
  | "upscale_video"
  | "interpolate_video"
  | "outpaint_video"
  | "matte_video"
  | "lip_sync"
  | "text_to_speech"
  | "text_to_music"
  | "text_to_sound"
  | "music_cover"
  | "music_extend"
  | "music_inpaint"
  | "stem_separation"
  | "audio_to_audio"
  | "video_to_audio"
  | "automatic_speech_recognition"
  | "generate_embedding"
  | "rerank"
  | "text_to_3d"
  | "image_to_3d"
  | "list_generations"
  | "get_generation"
  | "track_object";

export { estimatePromptTokens } from "../token-counter.js";

/**
 * Running token counts for one provider instance, alongside its running
 * `cost`. A caller that owns a stretch of work — a workflow node driving
 * `generateLoop` — takes a before/after snapshot and reports the difference as
 * that node's spend. Monotonic until {@link BaseProvider.resetCost}.
 */
export interface ProviderUsageTotals {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

/** A progress report from a running endpoint call. */
export interface EndpointProgress {
  /** Human-readable status, such as a queue position or a vendor log line. */
  message?: string;
  /** 0 to 1 when the vendor reports it. */
  progress?: number;
}

/** One raw call to a vendor endpoint, with arguments in the vendor's shape. */
export interface EndpointCallRequest {
  /** The vendor's endpoint or model id, such as "fal-ai/flux/dev",
   * "owner/model:version" or a KIE model name. */
  model: string;
  /** Arguments exactly as the vendor expects them. Media inputs are URLs the
   * caller obtained from uploadMedia or already had. */
  input: Record<string, unknown>;
  /** A vendor sub-route for providers with several endpoint families, such as
   * a KIE custom endpoint path or the Suno route. Providers document the
   * values they accept and reject others. */
  route?: string;
  signal?: AbortSignal;
  onProgress?: (event: EndpointProgress) => void;
}

export interface EndpointCallResult {
  /** The vendor's output JSON, unchanged. */
  output: unknown;
  /** The vendor's request, prediction or task id. */
  requestId: string | null;
  /** Vendor billing data the pack needs for cost reporting, such as KIE
   * credits consumed. Opaque to the runtime. */
  metadata?: Record<string, unknown>;
}

/** Bytes to store where a vendor can read them. */
export interface MediaUpload {
  bytes: Uint8Array;
  mimeType: string;
  filename?: string;
  signal?: AbortSignal;
}

export abstract class BaseProvider {
  readonly provider: ProviderId;
  private _cost = 0;
  private _usageTotals: ProviderUsageTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0
  };
  private _unpricedReason: string | null = null;
  private _lastCallTokens: number | null = null;
  private _emitMessage: ((msg: unknown) => void) | null = null;

  /**
   * Whether this provider has a built-in, server-side web search it runs
   * itself (e.g. Anthropic's `web_search_20250305` server tool, the Claude
   * Agent SDK's `WebSearch`). When `true`, a tool named
   * {@link WEB_SEARCH_TOOL_NAME} is fulfilled by the provider natively rather
   * than the SerpAPI-backed `WebSearchTool`. Default `false` (use the fallback).
   */
  get supportsNativeWebSearch(): boolean {
    return false;
  }

  /**
   * Whether this provider has a built-in, server-side image generator (e.g.
   * the OpenAI Responses `image_generation` tool). When `true`, a tool named
   * {@link IMAGE_GENERATION_TOOL_NAME} is rendered as the provider's native
   * tool — its result arrives as image content on the assistant message, not
   * as a function-call round-trip. Default `false` (use the fallback function
   * tool).
   */
  get supportsNativeImageGeneration(): boolean {
    return false;
  }

  /**
   * Whether this provider's chat API accepts a `video` content part. Only
   * providers that read a whole clip natively answer `true` — an
   * OpenAI-compatible endpoint re-hosting a video-capable model (AtlasCloud
   * serving `google/gemini-2.5-flash`, say) does not, because the wire format
   * has nowhere to put the bytes. Default `false`.
   */
  get supportsVideoInput(): boolean {
    return false;
  }

  supportsVideoInputForModel(_model: string): boolean {
    return this.supportsVideoInput;
  }

  setMessageEmitter(fn: (msg: unknown) => void): void {
    this._emitMessage = fn;
  }

  protected emitMessage(msg: unknown): void {
    if (this._emitMessage) this._emitMessage(msg);
  }

  /**
   * Report one non-chat provider call (image, video, speech, ASR, embedding…)
   * as an `llm_call` so the trace shows every provider call, not only chat.
   * Carries no token counts: those modalities bill per unit, not per token.
   * @internal
   */
  recordModalityCall(input: {
    operation: string;
    args: unknown[];
    startedAt: number;
    error?: unknown;
  }): void {
    if (!this._emitMessage) return;
    const prompt = input.args
      .map((arg) =>
        isObjectLike(arg) ? (arg as { prompt?: unknown }).prompt : undefined
      )
      .find(isString);
    this.emitMessage({
      type: "llm_call",
      node_id: "",
      provider: this.provider,
      operation: input.operation,
      model: extractModelId(input.args),
      messages: prompt ? [{ role: "user", content: prompt }] : [],
      response: null,
      tool_calls: null,
      tokens_input: null,
      tokens_output: null,
      cost: null,
      duration_ms: Date.now() - input.startedAt,
      error: input.error === undefined ? null : String(input.error),
      timestamp: new Date(input.startedAt).toISOString()
    });
  }

  /**
   * Record a failed provider call: a server-side log with the exact request,
   * and a `provider_call_failed` message so the surface showing the failure
   * can report it without the user copying a status code out of a toast.
   *
   * One call, so the log and the report can never disagree about what failed.
   * Public because the modality generator wrapper below is a free function.
   * @internal
   */
  recordCallFailure(input: Omit<ProviderCallFailureInput, "provider">): void {
    if (providerFailureKind(input.error) === "payment") {
      const errorCredential = getErrorBillingCredential(input.error);
      const accountKey = errorCredential
        ? creditAccountFor(this.provider, errorCredential, {
            settings: this._creditAccountSettings
          }).key
        : this._creditAccount?.key;
      if (accountKey) {
        markProviderCreditExhausted(accountKey, this.provider);
      }
    }
    logProviderRequestFailure({
      provider: this.provider,
      model: input.model ?? "unknown",
      request: input.request,
      nodetoolArgs: input.nodetoolArgs,
      error: input.error
    });
    if (!this._emitMessage) return;
    const failure = buildProviderCallFailure({
      ...input,
      provider: this.provider
    });
    if (failure) this.emitMessage(failure);
  }

  /**
   * Record the exact payload this provider is about to send to the upstream
   * API. Call this right before the network request in `generateMessage` /
   * `generateMessages`. On failure, the traced wrappers log precisely what was
   * sent (secrets redacted, large fields truncated). Safe to call even outside
   * a traced call — it is a no-op when no capture slot is active.
   */
  // HOLDOUT (anti-slop/no-unknown-parameters): see `setLastRequest` — the
  // honest type is `object | null`, which `no-object-parameters` forbids.
  protected recordRequestPayload(payload: unknown): void {
    setLastRequest(payload);
  }

  protected constructor(provider: ProviderId) {
    this.provider = provider;
    this.installModalityFailureLogging();
    this.installVideoFrameFallback();
  }

  /**
   * Chat already records what it sent and logs it on failure through
   * {@link generateMessageTraced} / {@link generateMessagesTraced}. The
   * non-chat modalities (image/video/audio/3D/embedding) are called directly,
   * so wrap every one a concrete provider actually overrides with the same
   * central failure logging.
   *
   * We replace methods on the instance (not the prototype), and only the ones
   * that differ from the base — so an unsupported modality keeps its base
   * "does not support" throw and never logs a spurious failure. Providers may
   * additionally call {@link recordRequestPayload} to log the exact wire body;
   * otherwise the call arguments are logged (binary buffers reduced to size
   * markers, secrets redacted).
   */
  private installModalityFailureLogging(): void {
    for (const name of MODALITY_PROMISE_METHODS) {
      const fn = this[name];
      if (!isCallable(fn) || fn === BaseProvider.prototype[name]) {
        continue;
      }
      // SAFETY: `name` comes from MODALITY_PROMISE_METHODS and the check above
      // proved this instance overrides it, so `fn` is that modality method.
      const original = fn as (...args: unknown[]) => Promise<ModalityResult>;
      Reflect.set(this, name, (...rawArgs: unknown[]): Promise<ModalityResult> =>
        withModalityCapture(async (alreadyActive) => {
          // Central entity expansion: descriptors into the prompt, reference
          // images onto the source list, before the concrete provider runs.
          const args = applyEntityReferences(name, rawArgs);
          const startedAt = Date.now();
          const call = (): Promise<ModalityResult> => original.apply(this, args);
          try {
            // A nested call (a batch helper delegating to its singular method)
            // stays inside the outer call's span.
            const result = alreadyActive
              ? await call()
              : await withSpan(`provider.${name}`, modalitySpanAttributes(this.provider, name, args), async (span) => {
                const value = await call();
                if (span) { applyUsageAttributes(span, peekLastUsage()); }
                return value;
              });
            if (!alreadyActive) {
              this.recordModalityCall({ operation: name, args, startedAt });
            }
            return result;
          } catch (err) {
            annotateProviderError(err, {
              provider: this.provider,
              model: extractModelId(args)
            });
            if (!alreadyActive) {
              this.recordModalityCall({
                operation: name,
                args,
                startedAt,
                error: err
              });
              const failureArgs =
                name === "referenceToVideo"
                  ? [referenceVideoDiagnostics(args)]
                  : args;
              this.recordCallFailure({
                model: extractModelId(args),
                operation: name,
                request: name === "referenceToVideo" ? undefined : peekLastRequest(),
                nodetoolArgs: failureArgs,
                error: err,
                startedAt
              });
            }
            throw err;
          }
        })
      );
    }

    for (const name of MODALITY_GENERATOR_METHODS) {
      const fn = this[name];
      if (!isCallable(fn) || fn === BaseProvider.prototype[name]) {
        continue;
      }
      const original = fn as (...args: unknown[]) => AsyncGenerator<unknown>;
      Reflect.set(this, name, (...args: unknown[]): AsyncGenerator<unknown> =>
        withSpanGen(`provider.${name}`, modalitySpanAttributes(this.provider, name, args), () =>
          wrapModalityGenerator(this, original, args, name)
        )
      );
    }
  }

  /**
   * Make a `video` content part readable by a provider whose chat API has no
   * place to put one: sample the clip into stills and send those instead.
   *
   * Wrapping the instance's own methods (the pattern
   * {@link installModalityFailureLogging} uses) is what makes it transparent.
   * Not every caller goes through the traced wrappers — `packages/llm-nodes`
   * and the jtbd optimizer call `generateMessages` straight — and a seam only
   * some callers pass through is not a fallback, it is a coin flip.
   *
   * A provider that reads video natively is left alone, and so is one whose
   * `generateMessage` delegates to its own `generateMessages`: by then the
   * video parts are already frames, and the second pass is a no-op.
   */
  private installVideoFrameFallback(): void {
    // An arrow, so the `async function*` below (which binds its own `this`)
    // still reaches this instance.
    const sample = (args: {
      messages: Message[];
      model: string;
      signal?: AbortSignal;
    }): Promise<Message[]> => this.sampleVideoAsFrames(args);

    // `generateMessage` and `generateMessages` are abstract, so a subclass that
    // implements only one leaves the other undefined at construction — wrap
    // what is there, the way installModalityFailureLogging does.
    const message = this.generateMessage;
    if (isCallable(message)) {
      const original = message.bind(this);
      Reflect.set(
        this,
        "generateMessage",
        async (
          args: Parameters<BaseProvider["generateMessage"]>[0]
        ): Promise<Message> =>
          original({ ...args, messages: await sample(args) })
      );
    }

    const messages = this.generateMessages;
    if (isCallable(messages)) {
      const original = messages.bind(this);
      Reflect.set(
        this,
        "generateMessages",
        async function* (
          args: Parameters<BaseProvider["generateMessages"]>[0]
        ): AsyncGenerator<ProviderStreamItem> {
          yield* original({
            ...args,
            messages: await sample(args)
          });
        }
      );
    }
  }

  /**
   * The messages to actually send: unchanged unless this provider cannot take
   * video and the conversation carries some.
   */
  private async sampleVideoAsFrames(args: {
    messages: Message[];
    model: string;
    signal?: AbortSignal;
  }): Promise<Message[]> {
    if (this.supportsVideoInputForModel(args.model) || !videoFrameFallbackEnabled()) {
      return args.messages;
    }
    // Returns the same array when nothing carries video, which is every call
    // but the rare one.
    return await expandVideoContentAsFrames(args.messages, {
      resolveUri: (uri) => this.resolveUri(uri),
      signal: args.signal,
      provider: this.provider
    });
  }

  static requiredSecrets(): string[] {
    return [];
  }

  /**
   * Why this provider cannot serve a call right now, or `null` when it can.
   *
   * The credential check (`isProviderConfigured`) runs before a provider is
   * ever constructed, so a provider that reaches this point has its keys. This
   * answers what a key cannot: an optional SDK nobody installed, a local
   * runtime the host lacks. `find_model` and `list_models` read it, so a model
   * nothing here can run is not offered as the best match — the failure lands
   * on the discovery call instead of on the paid generation call.
   */
  async unavailableReason(): Promise<string | null> {
    return null;
  }

  private _creditAccount: CreditAccount | null = null;
  private _creditAccountSettings: Record<string, string> | undefined = undefined;
  private _creditAccountResolver: (() => Promise<CreditAccount | null>) | null =
    null;

  /**
   * Tie this instance to the credential it was built with, so its remaining
   * credit can be read and a payment refusal remembered for that credential.
   * The registry calls it right after construction.
   * @internal
   */
  bindCreditAccount(
    account: CreditAccount,
    settings?: Record<string, string>
  ): void {
    this._creditAccount = account;
    if (settings !== undefined) {
      this._creditAccountSettings = settings;
    }
  }

  /**
   * Register a live credit-account resolver for OAuth-backed providers whose
   * bearer can switch accounts between calls so {@link creditStatus} reflects
   * the current account even before a new request runs.
   * @internal
   */
  bindCreditAccountResolver(
    resolver: () => Promise<CreditAccount | null>
  ): void {
    this._creditAccountResolver = resolver;
  }

  /**
   * The remaining credit on this provider's account, or `null` when nothing
   * is known: no balance endpoint and no payment refusal on record. Answers
   * from a short cache. See `provider-credits.ts`.
   */
  async creditStatus(
    options: ReadProviderCreditOptions = {}
  ): Promise<ProviderCredit | null> {
    if (this._creditAccountResolver) {
      const resolved = await this._creditAccountResolver();
      if (!resolved) return null;
      this._creditAccount = resolved;
    }
    if (!this._creditAccount) return null;
    return readProviderCredit(this._creditAccount, options);
  }

  /**
   * The operations beyond chat that this provider implements. Each concrete
   * provider lists its own; the base implements none. A capability belongs
   * here only when the matching method has a working implementation.
   */
  protected declaredCapabilities(): readonly ProviderCapability[] {
    return [];
  }

  /**
   * The capabilities this provider exposes: chat generation, which every
   * provider has, plus its {@link declaredCapabilities}.
   */
  getCapabilities(): ProviderCapability[] {
    return [
      ...new Set<ProviderCapability>([
        "generate_message",
        "generate_messages",
        ...this.declaredCapabilities()
      ])
    ];
  }

  /**
   * The provider's own record of the generations this account ran, newest
   * first. Only providers with a request-history API override this; the base
   * throws {@link ProviderGenerationsUnsupportedError} so a caller can tell
   * "this provider cannot answer" from "this provider ran nothing".
   *
   * This is the provider's truth, not NodeTool's: it covers generations made
   * outside this installation and carries the billed cost rather than the
   * estimate the local row holds until reconciliation.
   */
  async listGenerations(
    _query: ProviderGenerationQuery = {}
  ): Promise<ProviderGenerationPage> {
    throw new ProviderGenerationsUnsupportedError(this.provider, "list");
  }

  /**
   * One generation at the provider, by the provider's own request id — the id
   * the local row keeps as `provider_request_id`. Returns null when the
   * provider answers that it has no such request. Throws
   * {@link ProviderGenerationsUnsupportedError} when the provider has no
   * lookup API at all.
   */
  async getGeneration(
    _requestId: string,
    _options: ProviderGenerationLookup = {}
  ): Promise<ProviderGeneration | null> {
    throw new ProviderGenerationsUnsupportedError(this.provider, "get");
  }

  getContainerEnv(): Record<string, string> {
    return {};
  }

  /**
   * Release any resources held by this provider (HTTP connection pools, cached
   * model metadata, child processes, etc.). Default is a no-op; providers that
   * hold long-lived resources should override it. Safe to call more than once.
   * Callers that own a provider instance should invoke this on shutdown.
   */
  async close(): Promise<void> {}

  async hasToolSupport(_model: string): Promise<boolean> {
    return true;
  }

  /**
   * The input window, in tokens, this provider's own API reports for `model`,
   * or null when it has no such endpoint. Callers go through
   * `resolveContextWindow`, which falls back to models.dev.
   */
  async getContextWindow(_model: string): Promise<number | null> {
    return null;
  }

  trackUsage(model: string, usage: UsageInfo): number {
    // Accounting must never break a generation that already ran (and was
    // already billed by the provider): keep the token counts and record the
    // call as *unpriced*. A zero here would be written to the ledger as a real
    // zero, which reads as "this call was free" — the one thing it is not.
    let cost: number | undefined;
    try {
      cost = CostCalculator.calculate(model, usage, this.provider);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this._unpricedReason = `No unit price for ${this.provider}/${model}: ${reason}`;
      log.warn("Cost calculation failed; recording usage as unpriced", {
        model,
        provider: this.provider,
        error: reason
      });
    }
    this._cost += cost ?? 0;
    this._usageTotals.inputTokens += usage.inputTokens ?? 0;
    this._usageTotals.outputTokens += usage.outputTokens ?? 0;
    this._usageTotals.cachedTokens += usage.cachedTokens ?? 0;
    if (usage.inputTokens !== undefined) {
      this._lastCallTokens = usage.inputTokens + (usage.outputTokens ?? 0);
    }
    const tracked: LlmUsage = {
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      cachedInputTokens: usage.cachedTokens,
      cacheWriteTokens: usage.cacheWriteTokens
    };
    // Left unset rather than zero: `setLastUsage` charges the enclosing node
    // invocation with it, and an invented zero is spend nobody can audit.
    if (cost !== undefined) {
      tracked.cost = cost;
    }
    setLastUsage(tracked);
    log.debug("Cost tracked", { model, cost, total: this._cost });
    return cost ?? 0;
  }

  /** Record a direct USD spend (e.g. from provider-reported billing headers). */
  protected recordDirectCost(model: string, usd: number): void {
    if (!Number.isFinite(usd) || usd <= 0) return;
    this._cost += usd;
    setLastUsage({
      inputTokens: 0,
      outputTokens: 0,
      cost: usd
    });
    log.debug("Direct cost tracked", { model, cost: usd, total: this._cost });
  }

  /**
   * Why this provider's cost total is missing spend, when a price lookup
   * failed. Null when every tracked call was priced. A host writing a ledger
   * row reads it to record the row as unpriced (`cost: null`) instead of
   * booking an unpriced call as free.
   */
  get unpricedReason(): string | null {
    return this._unpricedReason;
  }

  /** Alias for getTotalCost() — mirrors Python's BaseProvider.cost property. */
  get cost(): number {
    return this._cost;
  }

  getTotalCost(): number {
    return this._cost;
  }

  /**
   * Input (cache reads and writes included) plus output tokens of the most
   * recent tracked call, as the provider reported them. The prompt of the next
   * call on the same transcript is at least this large, and unlike a local
   * estimate it counts the tool definitions and system prompt too. Null until
   * a call reports usage.
   */
  get lastCallTokens(): number | null {
    return this._lastCallTokens;
  }

  /** Running token counts across every call tracked on this instance. */
  get usageTotals(): ProviderUsageTotals {
    return { ...this._usageTotals };
  }

  /**
   * Log a provider call for cost tracking.
   * Base implementation logs to debug; subclasses or callers may persist to a Prediction model.
   */
  async logProviderCall(args: {
    userId: string;
    provider: string;
    model: string;
    cost: number;
    workflowId?: string | null;
  }): Promise<void> {
    log.debug("Provider call", {
      userId: args.userId,
      provider: args.provider,
      model: args.model,
      cost: args.cost,
      workflowId: args.workflowId ?? null
    });
  }

  resetCost(): void {
    this._cost = 0;
    this._unpricedReason = null;
    this._usageTotals = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
    this._lastCallTokens = null;
  }

  async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    return [];
  }

  async getAvailableImageModels(): Promise<ImageModel[]> {
    return [];
  }

  async getAvailableVideoModels(): Promise<VideoModel[]> {
    return [];
  }

  async getAvailableTTSModels(): Promise<TTSModel[]> {
    return [];
  }

  async getAvailableASRModels(): Promise<ASRModel[]> {
    return [];
  }

  /**
   * Music **generation** models exposed by this provider (e.g. MusicGen,
   * Stable Audio, Suno, MiniMax Music). Override on providers that can
   * synthesize music from a text prompt; the base returns none so the
   * `text_to_music` capability is advertised only when overridden.
   */
  async getAvailableMusicModels(): Promise<MusicModel[]> {
    return [];
  }

  /**
   * Sound-effect / foley / loop generation models exposed by this provider
   * (`text_to_sound`). Override on providers that synthesize standalone sound
   * effects from a text prompt.
   */
  async getAvailableSoundModels(): Promise<SoundModel[]> {
    return [];
  }

  /**
   * Audio **transform** models exposed by this provider (voice changers, stem
   * separators, denoisers, audio super-resolution). Override on providers that
   * can rewrite a recording; the base returns none so the `audio_to_audio`
   * capability is advertised only when overridden.
   */
  async getAvailableAudioToAudioModels(): Promise<AudioToAudioModel[]> {
    return [];
  }

  async getAvailableEmbeddingModels(): Promise<EmbeddingModel[]> {
    return [];
  }

  /** Reranking models exposed by this provider. */
  async getAvailableRerankModels(): Promise<RerankModel[]> {
    return [];
  }

  /**
   * 3D **generation** models exposed by this provider (e.g. Meshy's `latest`,
   * Rodin's `rodin-regular`). Override on providers that can synthesize 3D
   * assets from text and/or images.
   */
  async getAvailable3DModels(): Promise<Model3D[]> {
    return [];
  }

  abstract generateMessage(args: {
    messages: Message[];
    model: string;
    tools?: ProviderTool[];
    /** Force the model to call a specific tool by name, or "any" to require any tool call. */
    toolChoice?: string | "any";
    maxTokens?: number;
    temperature?: number;
    topP?: number;
    presencePenalty?: number;
    frequencyPenalty?: number;
    thinking?: ProviderThinkingConfig;
    effort?: ProviderEffort;
    /** Optional thread/conversation identifier for session-based providers. */
    threadId?: string | null;
    /**
     * Opaque continuation token from a prior turn (read off the last assistant
     * message). Providers that support server/SDK-side sessions resume from it
     * and send only the delta; stateless providers ignore it.
     */
    providerSession?: ProviderSession | null;
    /** Optional callback for native tool execution (used by providers with in-process MCP). */
    onToolCall?: (
      name: string,
      args: Record<string, unknown>
    ) => Promise<string>;
    /** Optional signal to abort the request. */
    signal?: AbortSignal;
  }): Promise<Message>;

  abstract generateMessages(args: {
    messages: Message[];
    model: string;
    tools?: ProviderTool[];
    /** Force the model to call a specific tool by name, or "any" to require any tool call. */
    toolChoice?: string | "any";
    maxTokens?: number;
    /**
     * Upper bound on internal agentic turns for providers that handle
     * multi-turn tool execution within a single call.
     * Ignored by providers that delegate the loop to the caller.
     */
    maxTurns?: number;
    temperature?: number;
    topP?: number;
    presencePenalty?: number;
    frequencyPenalty?: number;
    thinking?: ProviderThinkingConfig;
    effort?: ProviderEffort;
    audio?: Record<string, unknown>;
    /** Optional thread/conversation identifier for session-based providers. */
    threadId?: string | null;
    /**
     * Opaque continuation token from a prior turn (read off the last assistant
     * message). Providers that support server/SDK-side sessions resume from it
     * and send only the delta; stateless providers ignore it.
     */
    providerSession?: ProviderSession | null;
    /**
     * Lazily fetch the full conversation. When a session-based provider is
     * handed only the new delta in `messages` (to avoid reloading the whole
     * thread), it calls this to recover the complete history if it must prime
     * context — i.e. when a resume fails or the system prompt changed. Absent
     * when `messages` already holds the full history.
     */
    loadFullHistory?: () => Promise<Message[]>;
    /** Optional callback for native tool execution (used by providers with in-process MCP). */
    onToolCall?: (
      name: string,
      args: Record<string, unknown>
    ) => Promise<string>;
    /** Optional signal to abort the request. */
    signal?: AbortSignal;
  }): AsyncGenerator<ProviderStreamItem>;

  /** Traced wrapper around generateMessage. Use this instead of calling generateMessage directly. */
  async generateMessageTraced(
    args: Parameters<this["generateMessage"]>[0]
  ): Promise<Message> {
    const startTime = Date.now();
    const tracer = getTracer();

    const doCall = async (): Promise<Message> => {
      if (!tracer) return this.generateMessage(args);
      return tracer.startActiveSpan(
        `llm.chat ${this.provider}/${args.model}`,
        async (span) => {
          this.applyLlmRequestAttributes(span, args, false);
          try {
            const result = await this.generateMessage(args);
            const content =
              isString(result.content)
                ? result.content
                : stringifyTraceContent(result.content);
            span.setAttributes({
              "llm.response.role": result.role,
              "llm.response.tool_calls_count": result.toolCalls?.length ?? 0
            });
            if (traceContentAllowed()) { span.setAttribute("llm.response.content", traceTextContent(content)); }
            span.setStatus({ code: SpanStatusCode.OK });
            return result;
          } catch (err) {
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message: String(err)
            });
            span.recordException(err as Error);
            throw err;
          } finally {
            applyUsageAttributes(span, peekLastUsage());
            span.end();
          }
        }
      );
    };

    let result: Message | undefined;
    let error: string | undefined;
    let usage: LlmUsage | null = null;
    let requestPayload: unknown = null;
    const startedAt = Date.now();
    try {
      // withUsageCapture creates a per-call AsyncLocalStorage slot so
      // trackUsage() in the provider hands its numbers back to us.
      result = await withUsageCapture(async () => {
        try {
          const r = await doCall();
          usage = consumeLastUsage();
          return r;
        } finally {
          // Read the recorded wire payload while still inside the capture slot.
          requestPayload = peekLastRequest();
        }
      });
      return result;
    } catch (err) {
      annotateProviderError(err, {
        provider: this.provider,
        model: args.model
      });
      if (this.isContextExceededError(err)) {
        markContextExceeded(err, this.provider);
      }
      error = String(err);
      this.recordCallFailure({
        model: args.model,
        operation: "generateMessage",
        request: requestPayload,
        nodetoolArgs: {
          model: args.model,
          messages: args.messages,
          tools: args.tools
        },
        error: err,
        startedAt
      });
      throw err;
    } finally {
      this.emitMessage({
        type: "llm_call",
        node_id: "",
        provider: this.provider,
        model: args.model,
        messages: args.messages.map((m) => ({
          role: m.role,
          content: m.content
        })),
        response: result?.content ?? null,
        tool_calls:
          result?.toolCalls?.map((tc) => ({
            id: tc.id,
            name: tc.name,
            args: tc.args
          })) ?? null,
        tokens_input: usage ? (usage as LlmUsage).inputTokens : null,
        tokens_output: usage ? (usage as LlmUsage).outputTokens : null,
        cost: usage ? ((usage as LlmUsage).cost ?? null) : null,
        duration_ms: Date.now() - startTime,
        error: error ?? null,
        timestamp: new Date(startTime).toISOString()
      });
    }
  }

  private applyLlmRequestAttributes(
    span: Span,
    args: {
      messages: unknown[];
      model: string;
      tools?: unknown[];
      maxTokens?: number;
      temperature?: number;
    },
    streaming: boolean
  ): void {
    if (traceContentAllowed()) {
      span.setAttribute("llm.request.messages", messageTraceContent(args.messages.filter((message): message is Message => typeof message === "object" && message !== null && "role" in message)));
      span.setAttribute("llm.tool.names", stringifyTraceContent((args.tools ?? []).map((tool) => typeof tool === "object" && tool !== null && "name" in tool ? tool.name : null)));
    }
    span.setAttributes({
      "llm.provider": this.provider,
      "llm.model": args.model,
      "gen_ai.system": this.provider,
      "gen_ai.request.model": args.model,
      "gen_ai.operation.name": streaming ? "chat.stream" : "chat",
      "llm.request.message_count": args.messages.length,
      "llm.request.tools_count": args.tools?.length ?? 0,
      "llm.request.stream": streaming,
      // Only emit max_tokens / temperature when the caller actually set them —
      // a literal 0 is a valid value and shouldn't be confused with "unset".
      ...(args.maxTokens !== undefined && {
        "llm.request.max_tokens": args.maxTokens
      }),
      ...(args.temperature !== undefined && {
        "llm.request.temperature": args.temperature
      })
    });
  }

  /** Traced wrapper around generateMessages. Use this instead of calling generateMessages directly. */
  async *generateMessagesTraced(
    args: Parameters<this["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    const startTime = Date.now();
    log.info("LLM call", {
      provider: this.provider,
      model: args.model,
      toolCount: args.tools
        ? (args.tools as unknown[]).length
        : 0,
      hasOnToolCall: !!args.onToolCall
    });

    let fullResponse = "";
    const collectedToolCalls: Array<{
      id: string;
      name: string;
      args: unknown;
    }> = [];
    let error: string | undefined;

    // Per-call usage slot survives across the generator's yields by wrapping
    // each `next()` call in `runInSlot`.
    const { runInSlot, getUsage, getRequest } = createUsageSlot();
    const tracer = getTracer();
    const source = tracer
      ? this._tracedStream(args, tracer)
      : this.generateMessages(args);
    let exhausted = false;
    const startedAt = Date.now();

    try {
      while (true) {
        const result = await runInSlot(() => source.next());
        if (result.done) {
          exhausted = true;
          break;
        }
        const item = result.value;
        if ("type" in item && item.type === "chunk") {
          const chunk = item as { content?: string };
          if (chunk.content) fullResponse += chunk.content;
        }
        if ("id" in item && "name" in item && "args" in item) {
          const tc = item;
          collectedToolCalls.push({
            id: tc.id,
            name: tc.name,
            args: tc.args
          });
        }
        yield item;
      }
      log.debug("LLM call complete", {
        provider: this.provider,
        model: args.model
      });
    } catch (err) {
      annotateProviderError(err, {
        provider: this.provider,
        model: args.model
      });
      if (this.isContextExceededError(err)) {
        markContextExceeded(err, this.provider);
      }
      error = String(err);
      this.recordCallFailure({
        model: args.model,
        operation: "generateMessages",
        request: getRequest(),
        nodetoolArgs: {
          model: args.model,
          messages: args.messages,
          tools: args.tools
        },
        error: err,
        startedAt
      });
      throw err;
    } finally {
      // If the consumer cancelled early (broke out of for-await, threw, or
      // called return()), give the underlying generator a chance to close
      // so _tracedStream's finally runs and the LLM stream span ends.
      if (!exhausted) {
        await runInSlot(
          () =>
            source.return?.(undefined as never) ??
            Promise.resolve({
              done: true,
              value: undefined
            } as IteratorResult<ProviderStreamItem>)
        ).catch(() => {});
      }
      const usage = getUsage();
      this.emitMessage({
        type: "llm_call",
        node_id: "",
        provider: this.provider,
        model: args.model,
        messages: args.messages.map((m) => ({
          role: m.role,
          content: m.content
        })),
        response: fullResponse || null,
        tool_calls: collectedToolCalls.length > 0 ? collectedToolCalls : null,
        tokens_input: usage?.inputTokens ?? null,
        tokens_output: usage?.outputTokens ?? null,
        cost: usage?.cost ?? null,
        duration_ms: Date.now() - startTime,
        error: error ?? null,
        timestamp: new Date(startTime).toISOString()
      });
    }
  }

  /**
   * Run the agentic tool-calling loop and stream its events. This is the entry
   * point an agent harness calls; the harness no longer implements the loop
   * itself. The default implementation drives the standard external loop:
   * stream one {@link generateMessages} turn, collect any tool calls, run them
   * via the harness-supplied {@link executeTool}, append the results, and repeat
   * until the model stops calling tools (or `maxIterations` is hit).
   *
   * It yields the same {@link Chunk}/{@link ToolCall}/{@link ProviderSessionUpdate}
   * items a single turn does — for live display — plus a
   * {@link ProviderMessageEvent} for every finalized message (assistant turns
   * and tool results) so the harness can persist/collect them without
   * reassembling them from chunks.
   *
   * Providers whose backend runs its own agent loop (e.g. the Claude Agent SDK)
   * override this to drive that loop instead, while still emitting the same
   * stream items. `generateMessages` remains the single-turn primitive.
   */
  /**
   * Ask a {@link TurnBudget} to admit the turn that is about to be made.
   * Exposed to subclasses because a provider driving a backend's own agent
   * loop has to make the same call at the same point.
   *
   * Answers the reservation to hand back to `commit` after the turn, or `null`
   * when the budget refused. The handle belongs to this turn alone: another
   * loop sharing the budget settles its own.
   */
  protected _admitTurn(
    budget: TurnBudget,
    model: string,
    messages: readonly Message[]
  ): TurnReservationHandle | null {
    return budget.reserve({
      model,
      provider: this.provider,
      inputTokens: withEstimateMargin(estimatePromptTokens(messages))
    });
  }

  async *generateLoop(
    args: Parameters<this["generateMessages"]>[0] & {
      /**
       * Execute one tool call and return the result to feed back to the model
       * (and to store in the tool message). Usually result text; a tool may
       * instead return {@link MessageContent} blocks (e.g. an image) for
       * vision-capable providers. The harness owns tool resolution, gating, and
       * side effects; the provider only orchestrates.
       */
      executeTool?: (toolCall: ToolCall) => Promise<ProviderToolResult>;
      /** Cap on tool-calling rounds before stopping. Defaults to 25. */
      maxIterations?: number;
      /**
       * Run a turn's tool calls one at a time (in array order) instead of in
       * parallel. Required by consumers whose tools mutate shared state per call
       * and read it back before the next (e.g. the planner's plan builder), and
       * by consumers that abort the loop from inside a terminal tool. Defaults to
       * false (parallel) to keep chat's concurrent tool execution fast.
       */
      sequentialTools?: boolean;
      /**
       * Restrict this loop to the supplied tools. Defaults to false, retaining
       * provider-specific tool defaults. Overrides must not add implicit native
       * tools or skill tools outside the supplied set when true.
       */
      providedToolsOnly?: boolean;
      /**
       * Spend admission, consulted before every model turn. A refusal ends the
       * loop without making the call.
       *
       * **Contract for overrides.** A provider that overrides `generateLoop`
       * to drive a backend's own agent loop must call {@link _admitTurn}
       * before each model turn and `commit` after it — a ceiling only holds
       * where the turns are, and an override that ignores this makes the cap
       * advisory for every model it serves. Both current overrides honor it
       * (the Claude Agent SDK loop and OpenAI's Responses loop). TypeScript
       * cannot enforce this, so a new override that owns its turns owns this
       * too — including yielding one {@link ProviderStop} as its final item
       * when a refusal, rather than the model, ended the loop. Returning
       * silently reads to every consumer as a finished answer.
       *
       * Accepts a {@link RunBudget} as well, and then also honors that run's
       * deadline and cumulative turn count; the stop item names which ceiling
       * refused the turn.
       *
       * Reserve against the *evolving* transcript, not the opening prompt: a
       * backend that keeps the conversation server-side still bills for it,
       * and reserving against the delta prices a turn as if the conversation
       * had restarted.
       *
       * Reconciliation reads this provider instance's running cost, so a
       * budget must not be threaded through an instance two callers are
       * driving concurrently; the supervisor owns its provider for exactly
       * this reason.
       */
      turnBudget?: TurnBudget | RunBudget;
      /**
       * The run's workspace directory. Only providers that drive their own
       * agent loop over host tools read it — the Claude Agent SDK uses it as
       * the session `cwd` so its path-scoped built-ins resolve where the
       * NodeTool tools they replace would have. Ignored here.
       */
      workspaceDir?: string;
      /**
       * A native web search turn (`runNativeWebSearch`). A provider that
       * drives its own agent loop over host built-ins (the Claude Agent SDK)
       * offers only its search built-in and runs in an empty scratch
       * directory. Ignored here.
       */
      webSearchOnly?: boolean;
      /**
       * User-defined skills to expose to a provider that drives its own agent
       * loop with a native skill mechanism (the Claude Agent SDK). That
       * override materializes them as an isolated local plugin so its `Skill`
       * tool can load them on demand. Ignored by this base loop and every
       * provider that doesn't own its loop — those receive skills baked into
       * the system prompt by the caller instead.
       */
      skills?: ProviderSkill[];
      /**
       * Dereference the media references a message carries, just before the
       * request that needs the bytes. Usually
       * `ProcessingContext.resolveMessageMediaUris`.
       *
       * Tool results are appended inside this loop, so a host cannot resolve
       * them the way it resolves the opening history. Doing it here rather than
       * at the tool keeps pixels out of the conversation entirely: `view_image`
       * answers with an `asset://` reference, the transcript and the budget
       * estimate carry that reference, and the base64 exists only in the one
       * request body it is needed for. A ~200KB screenshot inlined into the
       * transcript instead estimates at ~190k tokens and is re-sent every
       * round.
       *
       * Only messages appended since the last turn are resolved, so a loop that
       * looks at three images reads three assets, not three per round.
       */
      resolveMedia?: (messages: Message[]) => Promise<Message[]>;
      /**
       * Rewrite the transcript before each model turn. Handed the messages the
       * loop is about to send; a returned list replaces them for this turn and
       * every later one, `undefined` keeps them. CodeAct hosts use it for the
       * model's `edit_context` edits and the meter line: the edit changes what
       * is sent, never what the host stored from the yielded message events.
       *
       * Only this base loop honors it. An override that keeps the
       * conversation on the backend (the Claude Agent SDK, OpenAI's Responses
       * loop) has no transcript to rewrite and ignores it.
       */
      rewriteMessages?: (messages: readonly Message[]) => Message[] | undefined;
    }
  ): AsyncGenerator<ProviderStreamItem> {
    return yield* tracedProviderLoop(this.provider, args.model, () => BaseProvider.prototype.generateBaseLoop.call(this, args));
  }

  private async *generateBaseLoop(args: Parameters<BaseProvider["generateLoop"]>[0]): AsyncGenerator<ProviderStreamItem> {
    const maxIterations = args.maxIterations ?? 25;
    const {
      executeTool,
      maxIterations: _omitMax,
      sequentialTools,
      providedToolsOnly: _omitProvidedToolsOnly,
      turnBudget: budgetArg,
      workspaceDir: _omitWorkspaceDir,
      webSearchOnly: _omitWebSearchOnly,
      skills: _omitSkills,
      resolveMedia,
      rewriteMessages,
      ...turnArgs
    } = args;
    const { runBudget, turnBudget } = resolveTurnBudget(budgetArg);
    const messages = [...args.messages];

    // What the provider is actually sent: `messages` with every media
    // reference dereferenced. Kept beside `messages` rather than replacing it,
    // so the budget still reserves against the references (what the loop
    // carries) and the tail is resolved once instead of once per round.
    let sent: Message[] = [];
    let resolvedUpTo = 0;
    const resolvedMessages = async (): Promise<Message[]> => {
      if (!resolveMedia) return messages;
      if (resolvedUpTo < messages.length) {
        sent.push(...(await resolveMedia(messages.slice(resolvedUpTo))));
        resolvedUpTo = messages.length;
      }
      return sent;
    };

    // Tools may carry their own `execute` (provider-dispatched) and/or a
    // `terminal` flag (end the loop after they run). Index by name so the
    // tool-execution section can look up the matching ProviderTool per call.
    const toolMap = new Map<string, ProviderTool>(
      (args.tools ?? []).map((t) => [t.name, t])
    );

    // Bridge to the legacy inline tool callback for any provider that executes
    // tools mid-stream instead of yielding ToolCall items. Real providers yield
    // ToolCall (handled below); this keeps the inline path working too. That
    // channel is string-only, so image results collapse to their text.
    let toolCallSeq = 0;
    const onToolCall = executeTool
      ? async (name: string, toolArgs: Record<string, unknown>) => {
          const call = { id: `call_${++toolCallSeq}`, name, args: toolArgs };
          const result = await tracedToolCall(call, () => executeTool(call));
          if (isProviderToolErrorResult(result)) {
            return toolResultToText(result.content);
          }
          return isString(result) ? result : toolResultToText(result);
        }
      : turnArgs.onToolCall;

    for (let iteration = 0; iteration < maxIterations; iteration++) {
      if (turnArgs.signal?.aborted) {
        yield PROVIDER_STOP_ABORTED;
        return;
      }
      if (runBudget?.deadline.expired()) {
        yield budgetStopItem(runBudget);
        return;
      }
      if (rewriteMessages) {
        const rewritten = rewriteMessages(messages);
        if (rewritten !== undefined) {
          // The resolved copy mirrors `messages` index for index, so it stays
          // good up to the first message the rewrite replaced. A meter stamp
          // on the newest result re-resolves that one message, not the
          // transcript.
          let same = 0;
          const bound = Math.min(rewritten.length, messages.length);
          while (same < bound && rewritten[same] === messages[same]) same++;
          messages.splice(0, messages.length, ...rewritten);
          if (sent.length === resolvedUpTo) {
            resolvedUpTo = Math.min(resolvedUpTo, same);
            sent.length = resolvedUpTo;
          } else {
            sent = [];
            resolvedUpTo = 0;
          }
        }
      }
      let reservation: TurnReservationHandle | null = null;
      if (turnBudget) {
        reservation = this._admitTurn(turnBudget, args.model, messages);
        if (reservation === null) {
          yield budgetStopItem(runBudget);
          return;
        }
      }
      beginProviderRound(this.provider, args.model);
      const costBeforeTurn = turnBudget ? this.getTotalCost() : 0;
      let assistantText = "";
      let finalizedAssistant: Message | undefined;
      const pending: ToolCall[] = [];
      // The round's `done: true` chunk, withheld until we know if it ends the
      // turn. Discarded when tools are pending — the next round supplies its own.
      let terminalChunk: ProviderStreamItem | undefined;

      // The reservation covers exactly one turn, so it is reconciled in a
      // `finally`: a turn that throws must release it. Left outstanding, a
      // single provider error would shrink the budget's headroom for good —
      // it is run-level and outlives the decision that hit the error.
      try {
        for await (const item of this.generateMessagesTraced({
          ...turnArgs,
          messages: await resolvedMessages(),
          onToolCall
        })) {
          if (turnArgs.signal?.aborted) break;
          if (isProviderMessageEvent(item)) {
            if (item.message.role === "assistant") {
              finalizedAssistant = item.message;
            }
            yield item;
            continue;
          }
          if (isProviderSessionUpdate(item)) {
            yield item;
            continue;
          }
          if ("id" in item && "name" in item && "args" in item) {
            pending.push(item);
            yield item;
            continue;
          }
          if (isProviderStop(item)) {
            // Only this loop ends a loop. A single turn never yields a stop,
            // so one arriving from `generateMessages` is not the loop's stop
            // and must not be forwarded as if it were.
            continue;
          }
          const chunk = item;
          // Only text belongs in the assistant message. Audio/image chunks carry
          // base64 in the same `content` field; concatenating those produced
          // assistant messages full of binary garbage.
          const isTextChunk =
            chunk.content_type === undefined || chunk.content_type === "text";
          if (
            isString(chunk.content) &&
            !chunk.thinking &&
            isTextChunk
          ) {
            assistantText += chunk.content;
          }
          // `done: true` closes the provider's *completion*, which is not the same
          // as the end of the turn — every provider emits one per tool-calling
          // round. Forwarding them made consumers (the chat composer's Stop
          // button) treat each round as the end of the turn. Hold the terminal
          // chunk until we know whether tools are pending; release it below only
          // when this round really is the last one.
          if (chunk.done === true) {
            terminalChunk = item;
            continue;
          }
          yield item;
        }
      } finally {
        // Replace the reservation with what the turn really cost. A zero delta
        // here is a real zero, not an unknown: `trackUsage` fires on every
        // completed call, so nothing recorded means nothing was billed. (The
        // Claude Agent SDK path cannot say that, which is why it commits
        // `null` instead — see its override.)
        if (turnBudget && reservation) {
          turnBudget.commit(reservation, this.getTotalCost() - costBeforeTurn);
        }
      }

      if (pending.length === 0) {
        if (terminalChunk !== undefined) {
          yield terminalChunk;
        }
        if (finalizedAssistant) {
          messages.push(finalizedAssistant);
        } else {
          const assistantMsg: Message = {
            role: "assistant",
            content: assistantText || null
          };
          messages.push(assistantMsg);
          yield { type: "message", message: assistantMsg };
        }
        // An abort mid-stream cut the turn short; the model did not end it.
        if (turnArgs.signal?.aborted) {
          yield PROVIDER_STOP_ABORTED;
        }
        return;
      }

      // The assistant turn requested tools — emit it (with the calls), run them,
      // then loop with the results appended.
      const assistantMsg: Message = {
        role: "assistant",
        content: assistantText || null,
        toolCalls: pending
      };
      // Carry Gemini thought-signature parts forward so multi-turn function
      // calling keeps working — the loop owns the message now, so a tool call
      // that arrived with raw parts can't stash them on the message itself.
      const rawParts = pending.find(
        (tc) => tc._rawGeminiParts
      )?._rawGeminiParts;
      if (rawParts) {
        assistantMsg._rawGeminiParts = rawParts;
      }
      const thinkingBlocks = pending.find(
        (tc) => tc._anthropicThinkingBlocks
      )?._anthropicThinkingBlocks;
      if (thinkingBlocks) {
        assistantMsg._anthropicThinkingBlocks = thinkingBlocks;
      }
      messages.push(assistantMsg);
      yield { type: "message", message: assistantMsg };

      // Dispatch order: a tool's own `execute` (provider-driven) wins; else the
      // harness-supplied `executeTool` callback; else the tool is unavailable.
      const runTool = async (tc: ToolCall): Promise<ProviderToolResult> => {
        const tool = toolMap.get(tc.name);
        try {
          if (tool?.execute) { const execute = tool.execute; return await tracedToolCall(tc, () => execute(tc.args ?? {}, tc.id)); }
          if (executeTool) return await tracedToolCall(tc, () => executeTool(tc));
          return `Tool "${tc.name}" is not available`;
        } catch (err) {
          // A throwing tool must not destroy the whole assistant turn: turn the
          // failure into an error result so the model still receives output for
          // every tool call (and sibling results are preserved). Without this,
          // Promise.all in the parallel path would reject before any result is
          // emitted, discarding the turn.
          const message = err instanceof Error ? err.message : String(err);
          return {
            content: `Error executing tool "${tc.name}": ${message}`,
            isError: true
          };
        }
      };

      // A tool flagged `terminal` ends the loop once its turn's results are
      // emitted (e.g. a finish/submit tool).
      let terminated = false;
      const imageMessages: Message[] = [];

      const emitToolResult = function* (
        tc: ToolCall,
        result: ProviderToolResult
      ): Generator<ProviderStreamItem> {
        let content: string | MessageContent[];
        let isError = false;
        if (isProviderToolErrorResult(result)) {
          content = result.content;
          isError = true;
        } else {
          content = result;
        }
        const { toolContent, imageMessage } = splitToolResultImages(content);
        const toolMsg: Message = {
          role: "tool",
          toolCallId: tc.id,
          content: toolContent
        };
        if (isError) {
          toolMsg.isError = true;
        }
        messages.push(toolMsg);
        yield { type: "message", message: toolMsg };
        if (imageMessage) {
          // The pixels ride a user message for the next model turn (most
          // providers can't render an image in a tool-result message). It is
          // in-flight only — pushed to the loop's messages but never yielded,
          // so it is never persisted or echoed, keeping saved history cheap.
          imageMessages.push(imageMessage);
        }
      };

      if (sequentialTools) {
        // One at a time so a tool can read the state a prior tool wrote, and so
        // a terminal tool can abort the loop mid-turn (skipping the rest).
        for (const tc of pending) {
          if (turnArgs.signal?.aborted) break;
          yield* emitToolResult(tc, await runTool(tc));
          if (toolMap.get(tc.name)?.terminal) {
            terminated = true;
            break;
          }
        }
      } else {
        if (turnArgs.signal?.aborted) {
          yield PROVIDER_STOP_ABORTED;
          return;
        }
        const results = await Promise.all(
          pending.map(async (tc) => ({ tc, content: await runTool(tc) }))
        );
        for (const { tc, content } of results) {
          yield* emitToolResult(tc, content);
          if (toolMap.get(tc.name)?.terminal) terminated = true;
        }
      }

      messages.push(...imageMessages);

      // A terminal tool ran this turn — stop after emitting its results. That
      // is the loop doing what it was asked, not a limit being hit, so it
      // carries no stop item.
      if (terminated) return;
    }
    yield {
      type: "stop",
      reason: "iterations",
      detail: `stopped after ${maxIterations} tool-calling round(s)`
    };
  }

  /** Internal: wrap generateMessages with OTel span */
  private async *_tracedStream(
    args: Parameters<this["generateMessages"]>[0],
    tracer: ReturnType<typeof getTracer> & object
  ): AsyncGenerator<ProviderStreamItem> {
    const span = tracer.startSpan(`llm.stream ${this.provider}/${args.model}`, {}, providerRoundContext());
    this.applyLlmRequestAttributes(span, args, true);
    let chunkCount = 0;
    let response = "";
    const stream = this.generateMessages(args);
    const active = trace.setSpan(providerRoundContext(), span);
    let exhausted = false;
    try {
      while (true) {
        const next = await context.with(active, () => stream.next());
        if (next.done) { exhausted = true; break; }
        const item = next.value;
        if (traceContentAllowed() && "content" in item && typeof item.content === "string" && !("thinking" in item && item.thinking) && (!("content_type" in item) || item.content_type === "text")) { response = traceTextContent(response + item.content); }
        chunkCount++;
        yield item;
      }
      span.setAttribute("llm.response.chunk_count", chunkCount);
      if (traceContentAllowed()) { span.setAttribute("llm.response.content", response); }
      span.setStatus({ code: SpanStatusCode.OK });
    } catch (err) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: String(err) });
      span.recordException(err as Error);
      throw err;
    } finally {
      if (!exhausted) { await context.with(active, () => stream.return(undefined)); }
      applyUsageAttributes(span, peekLastUsage());
      span.end();
    }
  }

  async textToImage(_params: TextToImageParams): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support textToImage`);
  }

  /**
   * Generate multiple images from a text prompt.
   *
   * Default implementation calls textToImage() sequentially as a fallback.
   * Providers that support native batch generation (e.g. FAL with num_images)
   * should override this for efficiency.
   */
  async textToImages(
    params: TextToImageParams,
    numImages: number
  ): Promise<Uint8Array[]> {
    const results: Uint8Array[] = [];
    for (let i = 0; i < numImages; i++) {
      results.push(await this.textToImage(params));
    }
    return results;
  }

  /**
   * Transform one or more source images into a single output image.
   *
   * The first image is the primary subject; providers that accept multiple
   * reference images (e.g. multi-image editing / composition) use the rest,
   * while single-image providers operate on `images[0]`.
   */
  async imageToImage(
    _images: Uint8Array[],
    _params: ImageToImageParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support imageToImage`);
  }

  /**
   * Generate multiple image-to-image results in one logical call.
   *
   * Default implementation calls imageToImage() sequentially as a fallback.
   * Providers that support native batch generation should override this.
   */
  async imageToImages(
    images: Uint8Array[],
    params: ImageToImageParams,
    numImages: number
  ): Promise<Uint8Array[]> {
    const results: Uint8Array[] = [];
    for (let i = 0; i < numImages; i++) {
      results.push(await this.imageToImage(images, params));
    }
    return results;
  }

  /**
   * Inpaint: regenerate the masked region of one or more source images
   * according to a prompt. Like {@link imageToImage} but mask-guided — the mask
   * is routed to whatever mask input the target endpoint declares.
   *
   * The first image is the primary subject; the mask in `params.mask` marks the
   * region to regenerate (white = regenerate).
   */
  async inpaint(
    _images: Uint8Array[],
    _params: InpaintingParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support inpaint`);
  }

  /**
   * Generate multiple inpaint results in one logical call.
   *
   * Default implementation calls inpaint() sequentially as a fallback.
   * Providers that support native batch generation should override this.
   */
  async inpaintImages(
    images: Uint8Array[],
    params: InpaintingParams,
    numImages: number
  ): Promise<Uint8Array[]> {
    const results: Uint8Array[] = [];
    for (let i = 0; i < numImages; i++) {
      results.push(await this.inpaint(images, params));
    }
    return results;
  }

  /**
   * Outpaint (uncrop): extend an image past its frame, filling the added area
   * with content that continues the scene. The first image is the subject;
   * providers that take reference images use the rest.
   */
  async outpaintImage(
    _images: Uint8Array[],
    _params: OutpaintImageParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support outpaintImage`);
  }

  /** Increase the resolution / detail of an image. */
  async upscaleImage(
    _image: Uint8Array,
    _params: UpscaleImageParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support upscaleImage`);
  }

  /** Remove the background from an image, returning an image with alpha. */
  async removeBackground(
    _image: Uint8Array,
    _params: RemoveBackgroundParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support removeBackground`);
  }

  /**
   * Estimate per-pixel depth. Returns a grayscale PNG at the input's size,
   * where brighter pixels are nearer to the camera.
   */
  async estimateDepth(
    _image: Uint8Array,
    _params: EstimateDepthParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support estimateDepth`);
  }

  /**
   * Segment an image into object masks. Returns one entry per object the model
   * found, in the model's own order; an empty array means it found nothing,
   * which is an answer rather than a failure.
   */
  async segmentImage(
    _image: Uint8Array,
    _params: SegmentImageParams
  ): Promise<ImageSegmentationMask[]> {
    throw new Error(`${this.provider} does not support segmentImage`);
  }

  /** Re-light a subject according to a prompt / background reference. */
  async relightImage(
    _image: Uint8Array,
    _params: RelightImageParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support relightImage`);
  }

  /** Convert a raster image into a vector (SVG) representation. */
  async vectorizeImage(
    _image: Uint8Array,
    _params: VectorizeImageParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support vectorizeImage`);
  }

  /**
   * Generate an editable layered SVG from a prompt: named groups, live text
   * and embedded raster layers, plus a raster preview where the provider
   * returns one.
   */
  async svgLayering(_params: SvgLayeringParams): Promise<SvgLayeringResult> {
    throw new Error(`${this.provider} does not support svgLayering`);
  }

  /** Generate an image from a video's content, guided by a prompt. */
  async videoToImage(
    _video: Uint8Array,
    _params: VideoToImageParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support videoToImage`);
  }

  /**
   * Split an image into full-canvas layers in z-order: index 0 is the
   * inpainted background, later layers are transparent foreground elements.
   */
  async decomposeLayers(
    _image: Uint8Array,
    _params: LayerDecompositionParams
  ): Promise<Uint8Array[]> {
    throw new Error(`${this.provider} does not support decomposeLayers`);
  }

  /**
   * Read a per-pixel map off an image: metric depth, surface normals or
   * instance segmentation, as a lossless image at the input's size.
   */
  async densePerception(
    _image: Uint8Array,
    _params: DensePerceptionParams
  ): Promise<DensePerceptionResult> {
    throw new Error(`${this.provider} does not support densePerception`);
  }

  async *textToSpeech(
    _args: TextToSpeechParams
  ): AsyncGenerator<StreamingAudioChunk> {
    yield* [];
    throw new Error(`${this.provider} does not support textToSpeech`);
  }

  /**
   * Override this for providers that return fully-encoded audio (FLAC, WAV,
   * MP3) instead of raw PCM samples. Returns null by default, meaning the
   * caller should fall back to the streaming PCM `textToSpeech()` path.
   *
   * Providers that honor `audioFormat` should return audio in that container
   * when possible and fall back to their default when the format is not
   * supported. The returned `mimeType` reflects the actual bytes produced.
   */
  async textToSpeechEncoded(
    _args: TextToSpeechParams
  ): Promise<EncodedAudioResult | null> {
    return null;
  }

  /**
   * True when this provider streams raw PCM via {@link textToSpeech}. Providers
   * that only return encoded audio files (e.g. FAL/KIE) leave the base method in
   * place and are consumed via {@link textToSpeechEncoded} instead.
   */
  supportsStreamingTextToSpeech(): boolean {
    return this.textToSpeech !== BaseProvider.prototype.textToSpeech;
  }

  /**
   * Generate music / instrumental audio from a text prompt. Music providers
   * return a fully-encoded audio file (mp3/wav/flac), so this resolves to an
   * {@link EncodedAudioResult} rather than streaming raw PCM. Providers that
   * expose music models via {@link getAvailableMusicModels} must override this.
   */
  async textToMusic(_params: TextToMusicParams): Promise<EncodedAudioResult> {
    throw new Error(`${this.provider} does not support textToMusic`);
  }

  /**
   * Generate a sound effect, foley clip, one-shot, or loop from a text prompt
   * (`text_to_sound`). Returns a fully-encoded audio file (mp3/wav/m4a).
   */
  async textToSound(_params: TextToSoundParams): Promise<EncodedAudioResult> {
    throw new Error(`${this.provider} does not support textToSound`);
  }

  /**
   * Re-render a song in a new style while it keeps its melody and structure
   * (`music_cover`). The source bytes are passed positionally. Providers list
   * the models that take it with `supportedTasks: ["music_cover"]`.
   */
  async musicCover(
    _source: Uint8Array,
    _params: MusicCoverParams
  ): Promise<EncodedAudioResult> {
    throw new Error(`${this.provider} does not support musicCover`);
  }

  /**
   * Continue a song forward, add an intro before it, or branch off at a
   * point inside it (`music_extend`).
   */
  async musicExtend(
    _source: Uint8Array,
    _params: MusicExtendParams
  ): Promise<EncodedAudioResult> {
    throw new Error(`${this.provider} does not support musicExtend`);
  }

  /**
   * Regenerate a time window of a song, add a layer over it, or extract one
   * part of it (`music_inpaint`). See {@link MusicInpaintParams.mode}.
   */
  async musicInpaint(
    _source: Uint8Array,
    _params: MusicInpaintParams
  ): Promise<EncodedAudioResult> {
    throw new Error(`${this.provider} does not support musicInpaint`);
  }

  /** Split a finished mix into its stems (`stem_separation`). */
  async separateStems(
    _source: Uint8Array,
    _params: StemSeparationParams
  ): Promise<StemSeparationResult> {
    throw new Error(`${this.provider} does not support separateStems`);
  }

  /**
   * Optional video-conditioned sound task. Call through requestVideoToAudio
   * for input and capability validation before dispatch.
   */
  async videoToAudio(
    _video: Uint8Array,
    _params: VideoToAudioParams
  ): Promise<EncodedAudioResult> {
    throw new Error(`${this.provider} does not support videoToAudio`);
  }

  /**
   * Rewrite a recording: convert the voice, isolate or denoise it, separate a
   * stem, raise its sample rate. The source bytes are passed positionally, the
   * direction rides in the params. Like {@link textToMusic} this resolves to an
   * {@link EncodedAudioResult} — every provider that offers these endpoints
   * hands back a file, not PCM.
   */
  async audioToAudio(
    _audio: Uint8Array,
    _params: AudioToAudioParams
  ): Promise<EncodedAudioResult> {
    throw new Error(`${this.provider} does not support audioToAudio`);
  }

  async automaticSpeechRecognition(_args: {
    audio: Uint8Array;
    model: string;
    language?: string;
    prompt?: string;
    temperature?: number;
    word_timestamps?: boolean;
  }): Promise<import("./types.js").ASRResult> {
    throw new Error(
      `${this.provider} does not support automaticSpeechRecognition`
    );
  }

  async textToVideo(_params: TextToVideoParams): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support textToVideo`);
  }

  /**
   * Animate a single source image into a video. Reference media uses
   * {@link referenceToVideo} so the input role remains explicit.
   */
  async imageToVideo(
    _image: Uint8Array,
    _params: ImageToVideoParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support imageToVideo`);
  }

  async referenceToVideo(
    _inputs: ReferenceToVideoInputs,
    _params: ReferenceToVideoParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support referenceToVideo`);
  }

  /** Track a source-frame box and return samples in absolute source milliseconds. */
  async trackObject(
    _video: Uint8Array,
    _params: ObjectTrackingParams
  ): Promise<ObjectTrackingResult> {
    throw new Error(`${this.provider} does not support object tracking`);
  }

  /** Restyle / edit an existing video, guided by a prompt. */
  async videoToVideo(
    _video: Uint8Array,
    _params: VideoToVideoParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support videoToVideo`);
  }

  /** Add source time before or after an existing video window. */
  async extendVideo(
    _video: Uint8Array,
    _params: ExtendVideoParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support extendVideo`);
  }

  /** Increase the resolution / detail of a video. */
  async upscaleVideo(
    _video: Uint8Array,
    _params: UpscaleVideoParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support upscaleVideo`);
  }

  /**
   * Cut the subject out of a video. Returns a grayscale mask video, white
   * where the subject is, timed like the source.
   */
  async matteVideo(
    _video: Uint8Array,
    _params: MatteVideoParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support matteVideo`);
  }

  /**
   * Synthesize intermediate frames so a clip plays at a higher frame rate (or
   * in slow motion at the same one).
   */
  async interpolateVideo(
    _video: Uint8Array,
    _params: InterpolateVideoParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support interpolateVideo`);
  }

  /** Extend a video past its frame, consistently across its frames. */
  async outpaintVideo(
    _video: Uint8Array,
    _params: OutpaintVideoParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support outpaintVideo`);
  }

  /** Drive a face in a video/image to match the speech in an audio track. */
  async lipSync(
    _video: Uint8Array,
    _params: LipSyncParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support lipSync`);
  }

  /**
   * Generate a 3D asset from a text prompt. Returns the encoded asset bytes
   * (typically GLB). Providers that support 3D generation should override.
   */
  async textTo3D(_params: TextTo3DParams): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support textTo3D`);
  }

  /**
   * Generate a 3D asset from a single reference image. Returns the encoded
   * asset bytes (typically GLB). Providers that support 3D generation should
   * override.
   */
  async imageTo3D(
    _image: Uint8Array,
    _params: ImageTo3DParams
  ): Promise<Uint8Array> {
    throw new Error(`${this.provider} does not support imageTo3D`);
  }

  async generateEmbedding(_args: {
    text: string | string[];
    model: string;
    dimensions?: number;
  }): Promise<number[][]> {
    throw new Error(`${this.provider} does not support generateEmbedding`);
  }

  /**
   * Embed images with a multimodal model. The vectors share a space with
   * `generateEmbedding` text from the same model, so a text query can rank
   * images. Providers with a multimodal embedding model override this.
   */
  async generateImageEmbedding(_args: {
    images: EmbeddingImage[];
    model: string;
    dimensions?: number;
  }): Promise<number[][]> {
    throw new Error(`${this.provider} does not support image embeddings`);
  }

  /** Score each document against the query, most relevant first. */
  async rerank(_params: RerankParams): Promise<RerankResult[]> {
    throw new Error(`${this.provider} does not support rerank`);
  }

  /**
   * True when callEndpoint is implemented. uploadMedia may still throw when
   * the vendor has no standalone upload step (Topaz uploads inside a job,
   * Hugging Face and ElevenLabs take inputs inline).
   */
  supportsEndpointCalls(): boolean {
    return false;
  }

  /**
   * Call one vendor endpoint with vendor-shaped arguments. Node packs reach
   * this through `ProcessingContext.callProviderEndpoint`, which wraps it in
   * the generation seam.
   */
  async callEndpoint(_req: EndpointCallRequest): Promise<EndpointCallResult> {
    throw new Error(`${this.provider} does not support endpoint calls`);
  }

  /** Store bytes where the vendor can read them and return the URL. */
  async uploadMedia(_upload: MediaUpload): Promise<string> {
    throw new Error(`${this.provider} does not support media uploads`);
  }

  /**
   * Fetch a result URL the vendor returned. The default uses
   * fetchExternalMedia, which applies the media egress policy. A provider
   * whose result URLs need credentials overrides it.
   */
  async downloadMedia(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    const response = await fetchExternalMedia(url, signal ? { signal } : undefined);
    if (!response.ok) {
      throw new Error(
        `${this.provider} media download failed: HTTP ${response.status}`
      );
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  /**
   * Whether `error` is this provider refusing the request because it exceeds
   * the model's context window. Default `false`: a provider whose signal has
   * not been established must not have one guessed for it, because a false
   * positive rewrites a transcript over an unrelated failure. Overridden by the
   * providers in `context-exceeded.ts`.
   */
  isContextExceededError(_error: unknown): boolean {
    return false;
  }

  isContextLengthError(error: unknown): boolean {
    const msg = String(error).toLowerCase();
    return msg.includes("context length") || msg.includes("maximum context");
  }

  /**
   * Check if an error is a rate limit error (HTTP 429).
   * Subclasses may override for provider-specific detection.
   */
  isRateLimitError(error: unknown): boolean {
    const msg = error instanceof Error ? error.message : String(error);
    // Match 429 as a standalone token, not as digits inside a larger number
    // (e.g. "request 4290", a byte count, or a model id like "gpt-4-0429").
    return /\b429\b|rate.?limit|too many requests/i.test(msg);
  }

  /**
   * Check if an error is an authentication error (HTTP 401/403).
   * Subclasses may override for provider-specific detection.
   */
  isAuthError(error: unknown): boolean {
    const msg = error instanceof Error ? error.message : String(error);
    // Match 401/403 as standalone tokens, not as digits inside a larger number
    // (e.g. "model gpt-4-0403 not found") which would misclassify unrelated
    // errors as auth failures and skip a retry that should have happened.
    return (
      /\b401\b|\b403\b|unauthorized|forbidden|authentication/i.test(msg) ||
      mentionsInvalidApiKey(msg)
    );
  }

  protected parseToolCallArgs(raw: unknown): Record<string, unknown> {
    if (isRecord(raw)) {
      return raw;
    }
    if (!isString(raw)) {
      return {};
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (isRecord(parsed)) {
        return parsed;
      }
      return {};
    } catch {
      return {};
    }
  }

  protected buildToolCall(id: string, name: string, args: unknown): ToolCall {
    return {
      id,
      name,
      args: this.parseToolCallArgs(args)
    };
  }

  /**
   * Resolve a URI to a `data:` URI that providers can consume directly.
   *
   * - `file://...`        → read an asset file, return `data:<mime>;base64,…`
   * - `/api/storage/<k>`  → read from getDefaultAssetsPath()/<k> (legacy fallback)
   * - Everything else     → returned unchanged (http/https/data: pass through)
   */
  protected async resolveUri(uri: string): Promise<string> {
    const { importNodeBuiltin } = await import("@nodetool-ai/config");
    const fsP =
      await importNodeBuiltin<typeof import("node:fs/promises")>(
        "node:fs/promises"
      );
    if (!fsP) {
      throw new Error(
        "resolveUri requires node:fs/promises (Node-only feature)"
      );
    }
    const pathMod =
      await importNodeBuiltin<typeof import("node:path")>("node:path");
    if (!pathMod) {
      throw new Error("resolveUri requires node:path (Node-only feature)");
    }

    const getAssetsRoot = () => fsP.realpath(getDefaultAssetsPath());
    const readAssetFile = async (filePath: string): Promise<Uint8Array> => {
      const assetsRoot = await getAssetsRoot();
      const assertContained = (candidate: string) => {
        const relative = pathMod.relative(assetsRoot, candidate);
        if (relative.startsWith("..") || pathMod.isAbsolute(relative)) {
          throw new Error("Asset URI resolves outside the asset directory");
        }
      };
      const requestedPath = pathMod.resolve(filePath);
      assertContained(requestedPath);
      const realPath = await fsP.realpath(requestedPath);
      assertContained(realPath);
      return await fsP.readFile(realPath);
    };

    const cloudProfile =
      typeof process !== "undefined" &&
      isCloudProfileActive(
        process.env[CLOUD_PROFILE_ENV],
        process.env[NODE_ENV_VAR]
      );

    if (/^file:\/\//i.test(uri)) {
      if (cloudProfile) {
        throw new Error(
          `Unresolved asset reference reached the model provider: ${uri}. ` +
            `Local file asset URIs are not permitted under the cloud profile.`
        );
      }
      const urlMod =
        await importNodeBuiltin<typeof import("node:url")>("node:url");
      if (!urlMod) {
        throw new Error("resolveUri file:// requires node:url");
      }
      const filePath = urlMod.fileURLToPath(uri);
      const bytes = await readAssetFile(filePath);
      const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
      const mime = EXT_TO_MIME[ext] ?? "application/octet-stream";
      return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
    }

    // Legacy: old messages stored with browser-facing /api/storage/ path
    if (/^\/?api\/storage\//i.test(uri)) {
      if (cloudProfile) {
        throw new Error(
          `Unresolved asset reference reached the model provider: ${uri}. ` +
            `Storage routes must be resolved before reaching the model provider.`
        );
      }
      const key = uri.replace(/^\/?api\/storage\//i, "");
      try {
        const assetsRoot = await getAssetsRoot();
        const decodedKey = decodeURIComponent(key);
        const bytes = await readAssetFile(
          pathMod.resolve(assetsRoot, decodedKey.replace(/^\/+/, ""))
        );
        const ext = key.split(".").pop()?.toLowerCase() ?? "";
        const mime = EXT_TO_MIME[ext] ?? "application/octet-stream";
        return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === "Asset URI resolves outside the asset directory"
        ) {
          throw error;
        }
        // Remote deployment: file not local, fall back to absolute HTTP
        const normalizedPath = uri.startsWith("/") ? uri : `/${uri}`;
        return `http://127.0.0.1:${process.env.PORT ?? 7777}${normalizedPath}`;
      }
    }

    // A reference scheme reaching a provider means the caller never
    // dereferenced it (see `ProcessingContext.resolveMessageMediaUris`). Say
    // that, instead of handing `asset://…` to `fetch` and reporting the SSRF
    // guard's "Refusing to fetch unsafe URL" — which names neither the asset
    // nor the real cause.
    if (
      /^(?:asset|package|memory|s3|supabase):\/\//i.test(uri)
    ) {
      throw new Error(
        `Unresolved asset reference reached the model provider: ${uri}. ` +
          `The asset bytes could not be loaded from storage.`
      );
    }

    return uri;
  }
}

/**
 * Promise-returning non-chat modality methods wrapped with central failure
 * logging. Batch helpers are included; nested delegation to their singular
 * method is logged once (see {@link withModalityCapture}).
 */
/**
 * What any of the wrapped modality methods resolves to — bytes for the image
 * and video tasks, an encoded audio result for speech and music, a transcript
 * for ASR, vectors for embeddings.
 */
type ModalityResult = Awaited<
  ReturnType<BaseProvider[(typeof MODALITY_PROMISE_METHODS)[number]]>
>;

function referenceVideoDiagnostics(args: unknown[]): Record<string, unknown> {
  const inputs = args[0];
  const params = args[1];
  const media = isRecord(inputs) ? inputs : {};
  const listBytes = (value: unknown): number =>
    Array.isArray(value)
      ? value.reduce(
          (total, item) =>
            total + (item instanceof Uint8Array ? item.byteLength : 0),
          0
        )
      : 0;
  return {
    image_count: Array.isArray(media.images) ? media.images.length : 0,
    video_count: Array.isArray(media.videos) ? media.videos.length : 0,
    image_bytes: listBytes(media.images),
    video_bytes: listBytes(media.videos),
    model: extractModelId([params])
  };
}

const MODALITY_PROMISE_METHODS = [
  "textToImage",
  "textToImages",
  "imageToImage",
  "imageToImages",
  "inpaint",
  "inpaintImages",
  "outpaintImage",
  "upscaleImage",
  "removeBackground",
  "estimateDepth",
  "relightImage",
  "vectorizeImage",
  "segmentImage",
  "textToSpeechEncoded",
  "textToMusic",
  "textToSound",
  "musicCover",
  "musicExtend",
  "musicInpaint",
  "separateStems",
  "videoToAudio",
  "automaticSpeechRecognition",
  "textToVideo",
  "imageToVideo",
  "referenceToVideo",
  "videoToVideo",
  "trackObject",
  "extendVideo",
  "upscaleVideo",
  "interpolateVideo",
  "outpaintVideo",
  "matteVideo",
  "lipSync",
  "textTo3D",
  "imageTo3D",
  "generateEmbedding",
  "generateImageEmbedding",
  "rerank"
] as const;

/** Async-generator non-chat modality methods wrapped with failure logging. */
const MODALITY_GENERATOR_METHODS = ["textToSpeech"] as const;

/**
 * Best-effort model id for failure logging. Modality params carry the model
 * either as a plain string (ASR, embeddings) or as a model object with an `id`
 * (image/video tasks). Returns "unknown" when neither is present.
 */
function extractModelId(args: unknown[]): string {
  for (const arg of args) {
    if (!isObjectLike(arg)) continue;
    const model = (arg as { model?: unknown }).model;
    if (isString(model)) return model;
    if (isObjectLike(model)) {
      const id = (model as { id?: unknown }).id;
      if (isString(id)) return id;
    }
  }
  return "unknown";
}

/**
 * Drive a provider's async-generator modality method (e.g. textToSpeech)
 * through a per-call slot — so `recordRequestPayload` is visible across yields —
 * and log centrally if it throws. The slot is wrapped around each `next()`
 * because AsyncLocalStorage does not persist across generator suspension.
 */
async function* wrapModalityGenerator(
  provider: BaseProvider,
  original: (...args: unknown[]) => AsyncGenerator<unknown>,
  args: unknown[],
  operationName: string
): AsyncGenerator<unknown> {
  const { runInSlot, getRequest } = createUsageSlot();
  const startedAt = Date.now();
  const source = original.apply(provider, args);
  let exhausted = false;
  let failure: unknown;
  try {
    while (true) {
      const result = await runInSlot(() => source.next());
      if (result.done) {
        exhausted = true;
        return result.value;
      }
      yield result.value;
    }
  } catch (err) {
    failure = err;
    annotateProviderError(err, {
      provider: provider.provider,
      model: extractModelId(args)
    });
    provider.recordCallFailure({
      model: extractModelId(args),
      operation: operationName,
      request: getRequest(),
      nodetoolArgs: args,
      error: err,
      startedAt
    });
    throw err;
  } finally {
    if (!exhausted) {
      await runInSlot(
        () =>
          source.return?.(undefined as never) ??
          Promise.resolve({
            done: true,
            value: undefined
          } as IteratorResult<unknown>)
      ).catch(() => {});
    }
    provider.recordModalityCall({
      operation: operationName,
      args,
      startedAt,
      error: failure
    });
  }
}

/** Metadata for a non-chat modality span. The prompt and media stay out of it. */
function modalitySpanAttributes(provider: string, operation: string, args: unknown[]): Record<string, string> {
  return {
    "gen_ai.system": provider,
    "gen_ai.operation.name": operation,
    "gen_ai.request.model": extractModelId(args)
  };
}

/** Attach gen_ai usage attributes to a span (no-op if usage is null). */
function applyUsageAttributes(span: Span, usage: LlmUsage | null): void {
  if (!usage) return;
  span.setAttributes({
    "gen_ai.usage.input_tokens": usage.inputTokens,
    "gen_ai.usage.output_tokens": usage.outputTokens,
    "gen_ai.usage.total_tokens": usage.inputTokens + usage.outputTokens,
    ...(usage.cachedInputTokens !== undefined && {
      "gen_ai.usage.cached_input_tokens": usage.cachedInputTokens
    }),
    ...(usage.cost !== undefined && { "gen_ai.usage.cost_usd": usage.cost })
  });
}

const EXT_TO_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  pdf: "application/pdf"
};

/**
 * Whether one line of `msg` holds "invalid", then "api", then "key" — the
 * regex `/invalid.*api.*key/i` without its polynomial backtracking on
 * provider-supplied error text.
 */
function mentionsInvalidApiKey(msg: string): boolean {
  return msg
    .toLowerCase()
    .split(/[\n\r\u2028\u2029]/)
    .some((line) => {
      const invalid = line.indexOf("invalid");
      if (invalid < 0) return false;
      const api = line.indexOf("api", invalid + "invalid".length);
      return api >= 0 && line.indexOf("key", api + "api".length) >= 0;
    });
}
