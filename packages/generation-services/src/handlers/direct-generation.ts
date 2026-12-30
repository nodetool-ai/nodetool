/**
 * One-shot model calls that skip the chat thread and the workflow runner:
 * the direct text, media and speech generation the sketch, timeline and
 * Studio surfaces drive over RPC, on the store port
 * (docs/plans/native-apps/sidecar.md, section 4.1).
 *
 * Data goes only through the store port. What differs between hosts comes in
 * as {@link DirectGenerationHost}: the provider resolver, the spend and quota
 * gates, the abort registration, the project and timeline checks the full
 * server makes against its own tables, and the webhook options.
 */
import { randomUUID } from "node:crypto";

import { getModelUnitPrice } from "@nodetool-ai/model-pricing";
import { extractPricingParams } from "@nodetool-ai/node-sdk/pricing-params";
import { resolveNodetoolDelegate } from "@nodetool-ai/protocol";
import type {
  GenerationReceipt,
  MusicGenerationRequest,
  MusicGenerationTiming,
  MusicTakeResult
} from "@nodetool-ai/protocol";
import { calculateChatCost } from "@nodetool-ai/runtime/cost-calculator";
import {
  GenerationAlreadyAcceptedError,
  IMAGE_MIME_TO_EXT,
  detectImageMime,
  expandEntitiesForGeneration,
  generateStructured,
  getAttachedGenerationOutputs,
  messageText
} from "@nodetool-ai/runtime/generation";
import type {
  BaseProvider,
  GenerationRecord,
  GenerationRequest,
  GenerationResult,
  ImageModel as ProviderImageModel,
  ImageToImageParams,
  ImageToVideoParams,
  InpaintingParams,
  Message as ProviderMessage,
  MessageContent,
  ProcessingContextModelInterfaces,
  TextToImageParams,
  TextToVideoParams,
  VideoModel as ProviderVideoModel
} from "@nodetool-ai/runtime";
import { createMediaEditRequest } from "@nodetool-ai/timeline/generative";

import type { GenerationCallbackOptions } from "../lifecycle.js";
import { linkGenerationAssets } from "../tracker.js";
import {
  compileMediaPresets,
  createGenerationRun,
  generateMusicBytes,
  generateSpeechBytes,
  mediaPresetSettings,
  type GenerationRun,
  type GenerationRunOptions
} from "./media-run.js";
import { destinationOf, recordGenerationDestination } from "./generation-destination.js";
import { resolveImageSize } from "./media-size.js";
import { runMusicGeneration } from "./music.js";
import {
  entityRefResolver,
  findAssetInfo,
  generationImageBytes,
  generationImageMime,
  readOwnedAsset,
  readOwnedAssets,
  referenceAssetId,
  resolveEntityReferenceImages,
  resolveNamedEntityReferences,
  resolveReferenceAssets,
  retrieveSourceAssetBytes,
  type AssetReadStore
} from "./references.js";
import { LEDGER_METHODS, requireStoreMethods } from "./store-methods.js";
import { isFiniteNumber, isRecord, isString } from "./wire-values.js";

/** What a gate answers: admitted, or refused with the reason the caller sees. */
export type GenerationGateDecision =
  | { allowed: true }
  | { allowed: false; reason: string };

/** One budget a request draws on, as a quota gate counts it. */
export interface GenerationQuotaNeed {
  kind: "tokens" | "media";
  provider: string;
  /** The pre-run estimate for media work, when one exists. */
  estimatedUsd?: number;
}

/**
 * The spend gate of the managed `nodetool` provider: admission against the
 * balance, and the reservation an admitted call holds while it runs, so
 * concurrent calls admit against each other.
 */
export interface GenerationSpendGate {
  admit(
    userId: string,
    estimatedUsd: number,
    models: readonly string[],
    reservationKey?: string
  ): Promise<GenerationGateDecision>;
  release(userId: string, key: string): Promise<void>;
}

/** The quota a self-hosted server sets on the keys it pays for. */
export interface GenerationQuotaGate {
  admit(
    userId: string,
    needs: readonly GenerationQuotaNeed[]
  ): Promise<GenerationGateDecision>;
}

/** What a host supplies to the direct generation handlers. */
export interface DirectGenerationHost {
  /** The store port: the full server's Drizzle port, the sidecar's daemon port. */
  store: ProcessingContextModelInterfaces;
  /** The caller's user id. Throws when the connection has none. */
  requireUserId(): string;
  /** Unset: every call fails with "No provider resolver configured". */
  resolveProvider?: (providerId: string, userId: string) => Promise<BaseProvider>;
  /**
   * Register an abort controller and hand back its deregistration, so `stop`
   * and a disconnect interrupt a model that is still generating.
   */
  registerAbort(controller: AbortController): () => void;
  /** Report a failure that does not fail the request, such as a lost cost row. */
  logError(message: string, error: unknown): void;
  /** The managed provider's spend gate. Unset: no balance check. */
  spend?: GenerationSpendGate;
  /** The quota gate. Unset: no quota. */
  quota?: GenerationQuotaGate;
  /** Refuse a project the user does not own. Unset: no project check. */
  assertProjectOwned?: (userId: string, projectId: string) => Promise<void>;
  /**
   * Refuse a request whose timeline context the user does not own, or whose
   * storyboard shot forbids the capability. Called before the references
   * resolve with no ids, and after a video edit's references resolve with
   * their asset ids. Unset: no timeline check.
   */
  assertTimelineGenerationAllowed?: (
    userId: string,
    request: DirectMediaGenerationRequest,
    resolvedReferenceIds: readonly string[]
  ) => Promise<void>;
  /** The webhook options of the durable fal lifecycle. No public URL, no webhook. */
  callbacks?: GenerationCallbackOptions;
  /** Whether a fal call runs the durable lifecycle. Default true. */
  durable?: boolean;
  /** Opens the generation run of one request. Default {@link createGenerationRun}. */
  createRun?: (options: GenerationRunOptions) => GenerationRun;
  /**
   * Cut the source window of a video edit from the source bytes. Default
   * {@link trimVideoWindow}, which re-encodes through the native media module.
   * A host without that module supplies its own.
   */
  trimVideoWindow?: (input: Uint8Array, startMs: number, endMs: number) => Promise<Uint8Array>;
}

export interface DirectMediaGenerationRequest {
  presetIds?: string[];
  mode:
    | "image"
    | "image_edit"
    | "inpaint"
    | "upscale"
    | "outpaint"
    | "svg_layering"
    | "video"
    | "audio_to_video"
    | "video_edit"
    | "video_extend"
    | "audio"
    | "music";
  provider: string;
  model: string;
  prompt: string;
  sourceAssetId?: string;
  audioAssetId?: string;
  personConsent?: { real_person: boolean; confirmed: boolean };
  maskAssetId?: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  resolution?: string;
  strength?: number;
  numInferenceSteps?: number;
  /** Sampling seed; providers that take none ignore it. */
  seed?: number;
  /** Magnification for "upscale", e.g. 2 or 4. */
  scale?: number;
  /** Source pixels to add on each side, for "outpaint". */
  padding?: {
    left?: number;
    right?: number;
    top?: number;
    bottom?: number;
  };
  durationSeconds?: number;
  extensionMode?: "start" | "end";
  variations?: number;
  voice?: string;
  speed?: number;
  language?: string;
  instructions?: string;
  audioFormat?: string;
  /**
   * Music mode operation (MUSIC-MODE.md section 10). With `mode: "music"`
   * it selects the timeline music generation path; without it the plain text-to-music path
   * runs (MD17).
   */
  music?: MusicGenerationRequest;
  /**
   * The RPC request id the client correlates the reply on.
   *
   * Recorded on the generation row so a client whose socket died before the
   * reply arrived can ask what became of the request rather than waiting for
   * a frame that was already delivered to a dead socket.
   */
  requestId?: string;
  /**
   * Aborts the provider call. The `cancel_generation` command fires it, so a
   * render the creator cancelled stops instead of finishing and billing.
   */
  signal?: AbortSignal;
  /** Submission-time timeline mapping for a native video edit. */
  sourceContext?: DirectMediaSourceContext;
  timelineContext?: { sequenceId: string; sourceClipId?: string; targetClipId?: string };
  capability?: "reference_to_video";
  /**
   * Ordered image references. `reference_to_video` and `video_edit` take
   * them as such; `image_edit` passes them to the model after the source.
   */
  referenceImages?: unknown[];
  referenceAssetIds?: readonly string[];
  entityIds?: readonly string[];
  referenceVideos?: unknown[];
  useReferenceVideoAudio?: boolean;
  /** Project captured when the request was accepted. */
  projectId?: string | null;
  /**
   * The thread the take belongs to: a Create session, or a chat whose takes
   * a Create tab shows. Recorded on the generation row so the tab can list
   * its takes again after a reload.
   */
  threadId?: string;
  /**
   * Client-supplied batch correlation token for a multi-shot storyboard still
   * render. Never trusted as a cross-user scope: the server combines it with
   * the authenticated `userId` and validated board identity to derive
   * `batchScope`.
   */
  batchId?: string;
  /**
   * Storyboard identifier paired with `batchId` on a multi-shot still render.
   */
  storyboardId?: string;
  destination?: GenerationRequest["destination"];
}

export interface DirectMediaSourceContext {
  sequenceId: string;
  clipId: string;
  sourceAssetId: string;
  sourceTakeId?: string;
  sourceStartMs: number;
  sourceEndMs: number;
  timelineStartMs: number;
  timelineDurationMs: number;
  speedMultiplier: number;
}

/** Source window matches the timeline span at one constant speed (1x unless extending). */
function isConstantSpeedWindow(
  context: DirectMediaSourceContext,
  allowSpeedChange: boolean
): boolean {
  const { sourceStartMs, sourceEndMs, timelineDurationMs, speedMultiplier } =
    context;
  const finite =
    Number.isFinite(sourceStartMs) &&
    Number.isFinite(timelineDurationMs) &&
    Number.isFinite(speedMultiplier);
  if (!finite || sourceStartMs < 0 || sourceEndMs <= sourceStartMs) {
    return false;
  }
  if (timelineDurationMs <= 0 || speedMultiplier <= 0) {
    return false;
  }
  if (!allowSpeedChange && speedMultiplier !== 1) {
    return false;
  }
  const expectedEndMs = sourceStartMs + timelineDurationMs * speedMultiplier;
  return Math.abs(sourceEndMs - expectedEndMs) <= 0.5;
}

export interface DirectMediaGenerationResult {
  asset_ids: string[];
  media_edit_references?: { referenceAssetIds: string[]; entityIds: string[] };
  /** Set when idempotency found an already accepted generation. */
  existing_generation_id?: string;
  /** Music mode takes, candidate by candidate and segment by segment. */
  music_takes?: MusicTakeResult[];
  /** Music mode backend timing. */
  timing?: MusicGenerationTiming;
}

/** The charge of a call on the managed provider. */
interface MediaMetering {
  /** The charge to state on the row, given what the delegate tracked. */
  statedCost: (trackedUsd: number) => NonNullable<GenerationReceipt["cost"]> | null;
  /** Every generation id this call opened, for the caller to verify. */
  generationIds: string[];
}

interface VideoEditReferences {
  prompt: string;
  assetIds: string[];
  entityIds: string[];
  images: Uint8Array[];
}
/**
 * Strip sentence punctuation after an `entity://` id. A loop, not `/\.+$/`:
 * the regex backtracks quadratically on a long dot run followed by another
 * character, and the prompt is user input.
 */
function trimTrailingDots(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === ".") end -= 1;
  return value.slice(0, end);
}

async function resolveVideoEditReferenceIds(
  store: AssetReadStore,
  userId: string,
  req: DirectMediaGenerationRequest
): Promise<Omit<VideoEditReferences, "images">> {
  const ownedResolver = entityRefResolver(store, userId);
  const assets = new Map<string, ReturnType<typeof ownedResolver.getAssetInfo>>();
  const requestedEntities = new Set([
    ...(req.entityIds ?? []),
    ...Array.from(req.prompt.matchAll(/entity:\/\/([A-Za-z0-9._~-]+)/g),
      (match) => trimTrailingDots(match[1]))
  ]);
  const resolvedEntityIds = new Set<string>();
  const resolver: ReturnType<typeof entityRefResolver> = {
    getAssetInfo: async (id) => {
      let pending = assets.get(id);
      if (!pending) {
        pending = ownedResolver.getAssetInfo(id);
        assets.set(id, pending);
      }
      const asset = await pending;
      const marker = asset?.metadata?.nodetool_entity;
      if (requestedEntities.has(id) && isRecord(marker) && isString(marker.name) && marker.name.trim()) {
        resolvedEntityIds.add(id);
      }
      return asset;
    }
  };
  const entityIds = [...new Set(req.entityIds ?? [])];
  const entityReferenceAssetIds: string[] = [];
  for (const id of entityIds) {
    const asset = await resolver.getAssetInfo(id);
    const marker = asset?.metadata?.nodetool_entity;
    if (!isRecord(marker) || !isString(marker.name) || !marker.name.trim()) {
      throw new Error(`Entity reference ${id} was not found`);
    }
    const referenceAssetId = isString(marker.reference_asset_id)
      ? marker.reference_asset_id.trim()
      : "";
    entityReferenceAssetIds.push(referenceAssetId || id);
  }
  const expanded = await expandEntitiesForGeneration(
    [req.prompt, ...entityIds.map((id) => `entity://${id}`)].join(" "),
    resolver
  );
  const assetIds = [...new Set([
    ...(req.referenceAssetIds ?? []),
    ...(req.referenceImages ?? []).map((ref) => referenceAssetId(ref, "image")),
    ...entityReferenceAssetIds,
    ...expanded.referenceImages.map((ref) =>
      ref.uri.slice("asset://".length, ref.uri.lastIndexOf("."))
    )
  ])];
  return { prompt: expanded.prompt, assetIds, entityIds: [...resolvedEntityIds] };
}

/**
 * Chars per token for the up-front spend estimate. Deliberately low (real
 * English averages nearer 4) so the estimate over-books rather than under.
 */
const ESTIMATE_CHARS_PER_TOKEN = 3;

/** Output budget assumed when a request names no `max_tokens`. */
const ESTIMATE_DEFAULT_OUTPUT_TOKENS = 4096;

/**
 * What one image block is worth to the estimate. A reference image costs on
 * the order of a thousand tokens across the providers that take them; the
 * estimate only has to over-book, and the real token cost is recorded when the
 * call returns.
 */
const IMAGE_ESTIMATE_CHARS = 4000;

/** Characters a message contributes to the estimate, text blocks included. */
function messageChars(
  content:
    | DirectTextContent
    | ReadonlyArray<{ type: string; text?: string | null }>
    | null
    | undefined
): number {
  if (!content) {
    return 0;
  }
  if (typeof content === "string") {
    return content.length;
  }
  if (!Array.isArray(content)) {
    return 0;
  }
  // A block's shape is only checked as `{ type: string }` + passthrough on the
  // wire, so a `{ type: "text" }` with no `text` reaches here. Reading `.length`
  // off it threw before the spend estimate was taken — a crash on the admission
  // path, not a refusal.
  return content.reduce(
    (sum, block) =>
      sum +
      (block.type === "text" && typeof block.text === "string"
        ? block.text.length
        : IMAGE_ESTIMATE_CHARS),
    0
  );
}

/**
 * A conservative up-front price for one text generation, in USD: every
 * character the messages carry counted as input tokens, plus the request's
 * whole output budget as output tokens, at the delegate model's rate.
 *
 * It over-estimates on purpose. The figure is what gets *reserved* for the
 * duration of the call, and the real cost replaces it afterwards — an
 * over-booking that is released beats letting concurrent calls each admit
 * against a balance none of them has spent yet.
 */
export function estimateDirectTextSpend(req: {
  provider: string;
  model: string;
  messages: ReadonlyArray<{
    content?:
      | DirectTextContent
      | ReadonlyArray<{ type: string; text?: string | null }>
      | null;
  }>;
  maxTokens?: number;
}): number {
  const delegate =
    req.provider === "nodetool" ? resolveNodetoolDelegate(req.model) : null;
  const modelId = delegate?.model ?? req.model;
  const providerId = delegate?.provider ?? req.provider;
  const chars = req.messages.reduce(
    (sum, m) => sum + messageChars(m.content),
    0
  );
  const inputTokens = Math.ceil(chars / ESTIMATE_CHARS_PER_TOKEN);
  const outputTokens = req.maxTokens ?? ESTIMATE_DEFAULT_OUTPUT_TOKENS;
  try {
    return calculateChatCost(modelId, inputTokens, outputTokens, 0, providerId);
  } catch {
    // An unpriced model estimates at zero: the gate still admits against the
    // balance, and the real cost is recorded when the call returns.
    return 0;
  }
}

/**
 * One message's content. An array carries image blocks alongside the text —
 * the storyboard's "Add your own style" hands the model reference pictures,
 * and the providers already read the same shape from a chat turn.
 */
export type DirectTextContent = string | MessageContent[];

export interface DirectTextGenerationRequest {
  provider: string;
  model: string;
  messages: Array<{ role: string; content: DirectTextContent }>;
  maxTokens?: number;
  /** Present → the call is structured output against this JSON Schema. */
  schema?: Record<string, unknown>;
  schemaName: string;
  schemaDescription: string;
}
/**
 * Refuse a bare prompt for a model the catalog lists as editing-only. Such a
 * model needs an input image, and its provider rejects the request with an
 * error that names neither the cause nor the fix (AtlasCloud's edit
 * endpoints answer "index 0 out of range"). An unlisted model, or one with
 * no declared tasks, is left to the provider.
 */
async function assertTextToImageModel(
  provider: BaseProvider,
  modelId: string
): Promise<void> {
  if (typeof provider.getAvailableImageModels !== "function") {
    return;
  }
  const model = (await provider.getAvailableImageModels()).find(
    (candidate) => candidate.id === modelId
  );
  const tasks = model?.supportedTasks;
  if (model && tasks?.length && !tasks.includes("text_to_image")) {
    throw new Error(
      `${model.name || modelId} only edits images and needs an input image. ` +
        "Choose a model that creates images from text."
    );
  }
}

/**
 * Whether `modelId` can take reference images through `image_to_image`.
 * Returns false only when the provider's catalog lists the model with declared
 * tasks that omit `image_to_image` (a text-only model such as Imagen). An
 * unlisted model or one with no declared tasks still tries `image_to_image`.
 */
async function modelSupportsImageToImage(
  provider: BaseProvider,
  modelId: string
): Promise<boolean> {
  if (typeof provider.getAvailableImageModels !== "function") {
    return true;
  }
  let models: ProviderImageModel[];
  try {
    models = await provider.getAvailableImageModels();
  } catch {
    return true;
  }
  const model = models.find((candidate) => candidate.id === modelId);
  const tasks = model?.supportedTasks;
  if (model && Array.isArray(tasks) && !tasks.includes("image_to_image")) {
    return false;
  }
  return true;
}

/** Clamp a requested variation count into [1, 8], defaulting non-finite values to 1. */
function clampVariations(raw: unknown): number {
  const n = Number(raw ?? 1);
  return Number.isFinite(n) ? Math.max(1, Math.min(Math.trunc(n), 8)) : 1;
}

/**
 * The direct text, media and transcription handlers of one connection. The
 * `generate_text`, `generate_media` and `transcribe_audio` commands call
 * them.
 */
export class DirectGenerationService {
  constructor(private readonly host: DirectGenerationHost) {}

  private resolveProvider(
    providerId: string,
    userId: string
  ): Promise<BaseProvider> {
    const resolve = this.host.resolveProvider;
    if (!resolve) {
      throw new Error("No provider resolver configured");
    }
    return resolve(providerId, userId);
  }

  /** Admit a managed-provider call against the spend gate, when there is one. */
  private admitSpend(
    userId: string,
    estimatedUsd: number,
    models: readonly string[],
    reservationKey?: string
  ): Promise<GenerationGateDecision> {
    return this.host.spend
      ? this.host.spend.admit(userId, estimatedUsd, models, reservationKey)
      : Promise.resolve({ allowed: true });
  }

  /** Record the token cost of a direct call as a completed ledger row. */
  private async recordCost(
    userId: string,
    row: {
      provider: string;
      model: string;
      node_type: string;
      cost: number;
      currency: string;
      billing_unit?: string;
      quantity?: number;
      workflow_id: null;
      node_id: string;
      status: string;
    }
  ): Promise<GenerationRecord> {
    if (!this.host.store.createGenerationRecord) {
      throw new Error("The store cannot record generations");
    }
    const written = await this.host.store.createGenerationRecord({
      userId,
      row
    });
    if (!written.ok) {
      throw new Error(`The cost row was not written: ${written.error}`);
    }
    return written.row;
  }

  /**
   * Run a one-shot text generation and return the answer — no chat thread, no
   * job row, no workflow. The text twin of `runDirectMediaGeneration`, and
   * what a surface calls when it needs a model to write or decide one thing.
   *
   * With a schema the call is structured output: the model is forced through
   * one tool whose input schema is that shape, and the parsed object comes
   * back in `data`. `generateStructured` owns that mechanism, shared with the
   * Director node and the agent nodes, so a schema answered here and a schema
   * answered in a workflow are answered the same way.
   */
  async runDirectTextGeneration(
    req: DirectTextGenerationRequest
  ): Promise<{ text: string; data: Record<string, unknown> | null }> {
    if (!this.host.resolveProvider) {
      throw new Error("No provider resolver configured");
    }
    if (!req.model) {
      throw new Error("model is required");
    }
    if (req.messages.length === 0) {
      throw new Error("prompt or messages is required");
    }
    const userId = this.host.requireUserId();
    const provider = await this.resolveProvider(req.provider, userId);
    if (req.provider !== "nodetool") {
      // Outside the managed provider, only a self-hosted server's quota
      // applies, and only when the server's key pays.
      await this.requireQuota(userId, [{ kind: "tokens", provider: req.provider }]);
      return this.runDirectTextGenerationInner(req, provider);
    }

    // NodeTool's managed provider: admit against the balance (including
    // in-flight reservations), hold the estimate for the duration of the call
    // so concurrent requests admit against each other, and record the real
    // token cost as a prediction row so the balance decrements.
    const estimatedUsd = estimateDirectTextSpend(req);
    const reservationKey = `text:${randomUUID()}`;
    const decision = await this.admitSpend(userId, estimatedUsd, [req.model], reservationKey);
    if (!decision.allowed) {
      throw new Error(decision.reason);
    }
    try {
      const result = await this.runDirectTextGenerationInner(req, provider);
      // The estimate deliberately over-books, so the tracked token cost is
      // the charge — never the reservation.
      const cost = provider.getTotalCost();
      if (cost > 0) {
        try {
          await this.recordCost(userId, {
            provider: "nodetool",
            model: req.model,
            node_type: req.schema ? "direct.structured" : "direct.text",
            cost,
            currency: "USD",
            billing_unit: "tokens",
            quantity: 1,
            workflow_id: null,
            node_id: "",
            status: "completed"
          });
        } catch (err) {
          this.host.logError("direct text cost persistence failed", err);
        }
      }
      return result;
    } finally {
      await this.host.spend?.release(userId, reservationKey);
    }
  }

  /**
   * The provider call itself. Runs under an abort signal registered on the
   * connection, so a `stop` command or a dropped socket interrupts a model
   * that is still generating instead of billing for an answer nobody reads.
   */
  private async runDirectTextGenerationInner(
    req: DirectTextGenerationRequest,
    provider: BaseProvider
  ): Promise<{ text: string; data: Record<string, unknown> | null }> {
    const messages: ProviderMessage[] = req.messages.map((m) => ({
      role: (m.role === "system" || m.role === "assistant" || m.role === "tool"
        ? m.role
        : "user") as ProviderMessage["role"],
      content: m.content,
      toolCallId: null,
      toolCalls: null,
      threadId: null
    }));

    const abort = new AbortController();
    const deregister = this.host.registerAbort(abort);
    try {
      if (req.schema) {
        const data = await generateStructured(provider, {
          messages,
          model: req.model,
          maxTokens: req.maxTokens,
          toolName: req.schemaName,
          toolDescription: req.schemaDescription,
          schema: req.schema,
          signal: abort.signal
        });
        return { text: "", data };
      }
      const result = await provider.generateMessageTraced({
        messages,
        model: req.model,
        maxTokens: req.maxTokens,
        signal: abort.signal
      });
      return { text: messageText(result.content), data: null };
    } finally {
      deregister();
    }
  }

  /**
   * Run a one-shot media-generation request (text-to-image, image-to-image,
   * text-to-video, or text-to-audio) and return the produced asset ids.
   * Mirrors the image / image_edit / video / audio branches of
   * `handleMediaGenerationMessage` but skips the chat-thread machinery —
   * the caller wants asset ids, not a streamed Message row.
   *
   * Used by the `generate_media` RPC for the sketch editor's direct-gen
   * image layers and the timeline's direct-gen video / audio clips; the
   * chat-path equivalents stay in `handleMediaGenerationMessage` for now.
   */
  async runDirectMediaGeneration(
    req: DirectMediaGenerationRequest
  ): Promise<DirectMediaGenerationResult> {
    if (!this.host.resolveProvider) {
      throw new Error("No provider resolver configured");
    }
    if (!req.model) {
      throw new Error("model is required");
    }
    if (req.personConsent?.real_person && !req.personConsent.confirmed) {
      throw new Error("Confirm the person's consent before generating.");
    }
    if (req.mode === "audio_to_video" && (!req.sourceAssetId || !req.audioAssetId)) {
      throw new Error("audio_to_video requires source_asset_id and audio_asset_id");
    }
    // An upscale or a reframe works from the image alone; the prompt is an
    // optional hint there. A preset supplies its own text, so a request that
    // names one needs no prompt of its own (the effects gallery sends none).
    const promptOptional =
      req.mode === "upscale" ||
      req.mode === "outpaint" ||
      Boolean(req.presetIds?.length);
    if (!promptOptional && (!req.prompt || !req.prompt.trim())) {
      throw new Error("prompt is required");
    }
    if (req.music && req.mode !== "music") {
      throw new Error("A music object requires music mode");
    }
    if (req.mode !== "video_edit" && (req.referenceAssetIds?.length || req.entityIds?.length)) {
      throw new Error("Entity and reference asset ids require video_edit mode");
    }
    if (req.capability === "reference_to_video") {
      if (req.mode !== "video") {
        throw new Error("reference_to_video requires video mode");
      }
      if (req.sourceAssetId) {
        throw new Error(
          "reference_to_video uses reference_images and reference_videos, not source_asset_id"
        );
      }
      if (!req.referenceImages?.length && !req.referenceVideos?.length) {
        throw new Error(
          "reference_to_video requires at least one reference image or video"
        );
      }
      if (req.useReferenceVideoAudio && !req.referenceVideos?.length) {
        throw new Error(
          "Reference video audio requires at least one reference video"
        );
      }
    } else if (
      (req.referenceImages?.length &&
        req.mode !== "video_edit" &&
        req.mode !== "image_edit" &&
        req.mode !== "image") ||
      req.referenceVideos?.length ||
      req.useReferenceVideoAudio !== undefined
    ) {
      throw new Error(
        "Reference inputs require the reference_to_video capability"
      );
    }
    const presetMode = req.capability === "reference_to_video" ? "reference_to_video"
      : req.mode === "video" && req.sourceAssetId ? "image_to_video" : req.mode;
    const presets = compileMediaPresets(req.presetIds, req.provider, req.model, presetMode, req.prompt);
    const settings = mediaPresetSettings(presets, presetMode);
    req = { ...req, prompt: presets.prompt,
      ...(typeof settings.width === "number" && { width: settings.width }),
      ...(typeof settings.height === "number" && { height: settings.height }),
      ...(typeof settings.aspect_ratio === "string" && { aspectRatio: settings.aspect_ratio }),
      ...(typeof settings.resolution === "string" && { resolution: settings.resolution }),
      ...(typeof settings.duration_seconds === "number" && { durationSeconds: settings.duration_seconds }),
      ...(typeof settings.strength === "number" && { strength: settings.strength }),
      ...(typeof settings.num_inference_steps === "number" && { numInferenceSteps: settings.num_inference_steps }),
      ...(typeof settings.seed === "number" && { seed: settings.seed })
    };
    const userId = this.host.requireUserId();
    const store = this.host.store;
    if (req.projectId && req.projectId !== "default") {
      await this.host.assertProjectOwned?.(userId, req.projectId);
    }
    if (req.threadId) {
      if (!store.getThread) {
        throw new Error("The store cannot read threads");
      }
      const thread = await store.getThread({ userId, id: req.threadId });
      if (!thread) {
        throw new Error("Thread not found");
      }
    }
    await this.host.assertTimelineGenerationAllowed?.(userId, req, []);
    const videoEditReferenceIds = req.mode === "video_edit"
      ? await resolveVideoEditReferenceIds(store, userId, req)
      : undefined;
    if (videoEditReferenceIds) {
      await this.host.assertTimelineGenerationAllowed?.(userId, req, videoEditReferenceIds.assetIds);
    }
    const provider = await this.resolveProvider(req.provider, userId);
    const videoEditReferences = videoEditReferenceIds ? {
      ...videoEditReferenceIds,
      images: await resolveReferenceAssets(store, userId, videoEditReferenceIds.assetIds.map(asset_id => ({ asset_id })), "image")
    } : undefined;
    if (req.mode === "video_edit" || req.mode === "video_extend") {
      const extension = req.mode === "video_extend";
      const task = extension ? "extend_video" : "video_to_video";
      const context = req.sourceContext;
      if (!req.sourceAssetId) {
        throw new Error(`source_asset_id is required for ${req.mode}`);
      }
      // Without a source window the whole clip is extended: the Create view
      // extends a library clip, the timeline a trimmed span of one.
      if (
        extension &&
        ((req.extensionMode !== "start" && req.extensionMode !== "end") ||
          !Number.isFinite(req.durationSeconds) ||
          (req.durationSeconds ?? 0) <= 0 ||
          (req.variations !== undefined && req.variations !== 1))
      ) {
        throw new Error(
          "video_extend requires start/end extension_mode, a positive duration and one variation"
        );
      }
      if (context && context.sourceAssetId !== req.sourceAssetId) {
        throw new Error("source_context does not match source_asset_id");
      }
      if (context && !isConstantSpeedWindow(context, extension)) {
        throw new Error(
          "source_context contains an invalid constant-speed window"
        );
      }
      if (
        typeof provider.getCapabilities === "function" &&
        !provider.getCapabilities().includes(task)
      ) {
        throw new Error(
          `Provider ${req.provider} does not support the ${task} task`
        );
      }
      if (typeof provider.getAvailableVideoModels === "function") {
        const model = (await provider.getAvailableVideoModels()).find(
          (candidate) => candidate.id === req.model
        );
        if (!model?.supportedTasks?.includes(task)) {
          throw new Error(
            `Model ${req.model} does not support the ${task} task`
          );
        }
        if (videoEditReferences?.assetIds.length &&
            !model.supportedTasks.includes("video_to_video_reference")) {
          throw new Error(`Model ${req.model} does not support video edit reference images`);
        }
        if (
          extension &&
          model.durations?.length &&
          !model.durations.includes(req.durationSeconds ?? 0)
        ) {
          throw new Error("Choose a supported extension duration.");
        }
      } else if (videoEditReferences?.assetIds.length) {
        throw new Error(`Model ${req.model} has no video edit reference capabilities`);
      }
    }
    if (req.provider !== "nodetool") {
      // Outside the managed provider, only a self-hosted server's quota
      // applies, and only when the server's key pays.
      await this.requireQuota(userId, [
        {
          kind: "media",
          provider: req.provider,
          estimatedUsd: this.estimateMediaUsd(req)
        }
      ]);
      try {
        return await this.runRecordedMedia(req, provider, presets, undefined, videoEditReferences);
      } catch (error) {
        if (error instanceof GenerationAlreadyAcceptedError) {
          return {
            asset_ids: [],
            existing_generation_id: error.generationId
          };
        }
        throw error;
      }
    }

    // NodeTool's managed provider: admit against the balance (including
    // in-flight reservations), reserve the unit-price estimate for the
    // duration of the call, and record the spend as a prediction row so the
    // balance actually decrements. Cost is the larger of the delegate's own
    // tracked cost and the unit-price estimate — fal-style delegates bill
    // per unit and track nothing themselves.
    const variations = clampVariations(req.variations);
    const effectiveDurationSeconds =
      req.mode === "video_extend"
        ? req.durationSeconds
        : req.sourceContext
          ? req.sourceContext.timelineDurationMs / 1000
          : req.durationSeconds;
    // What the request states about the job, in the vocabulary the catalogs
    // bill in — a per-second video model prices the clip asked for, not one
    // second of it.
    const priceParams = extractPricingParams({
      resolution: req.resolution,
      duration_seconds: effectiveDurationSeconds,
      width: req.width,
      height: req.height
    });
    const unit = getModelUnitPrice(
      { id: req.model, provider: "nodetool" },
      priceParams
    );
    const unitPrice =
      unit && !unit.declined && isFiniteNumber(unit.unit_price)
        ? unit.unit_price
        : 0;
    const estimatedUsd = unitPrice * variations;
    const reservationKey = `media:${randomUUID()}`;
    const decision = await this.admitSpend(userId, estimatedUsd, [req.model], reservationKey);
    if (!decision.allowed) {
      throw new Error(decision.reason);
    }
    try {
      // The generation seam writes the row (docs/media-generation-tracking-
      // design.md § 8, S5). The managed provider's charge is the larger of the
      // delegate's own tracked cost and the unit-price estimate — fal-style
      // delegates bill per unit and track nothing themselves — and reaches the
      // row as the receipt, which wins over the catalog.
      const generationIds: string[] = [];
      let result: DirectMediaGenerationResult;
      try {
        result = await this.runRecordedMedia(req, provider, presets, {
          generationIds,
          statedCost: (tracked) => {
            const cost = Math.max(tracked, estimatedUsd);
            return cost > 0
              ? {
                  amount: cost,
                  currency: "USD",
                  billing_unit: unit?.billing_unit ?? null,
                  quantity: variations,
                  unit_price: cost / variations
                }
              : null;
          }
        }, videoEditReferences);
      } catch (error) {
        if (error instanceof GenerationAlreadyAcceptedError) {
          return {
            asset_ids: [],
            existing_generation_id: error.generationId
          };
        }
        throw error;
      }
      // The tracker writes best-effort and says so in its own log; the
      // managed path is the one that decrements a balance, so a row that did
      // not land is reported on the session as well.
      for (const id of generationIds) {
        try {
          if (!store.getGeneration) {
            throw new Error("The store cannot read generations");
          }
          const row = await store.getGeneration({ userId, id });
          if (!row || row.status !== "completed") {
            throw new Error(`generation ${id} has no completed row`);
          }
        } catch (err) {
          this.host.logError("direct media cost persistence failed", err);
          break;
        }
      }
      return result;
    } finally {
      await this.host.spend?.release(userId, reservationKey);
    }
  }

  /**
   * Run the media call, then record its destination: a take for a timeline
   * clip gets its output and attachment rows (generation-destination.ts).
   * A record that fails is logged, and the call still answers its assets.
   */
  private async runRecordedMedia(
    req: DirectMediaGenerationRequest,
    provider: BaseProvider,
    presets: ReturnType<typeof compileMediaPresets>,
    metering: MediaMetering | undefined,
    videoEditReferences?: VideoEditReferences
  ): Promise<DirectMediaGenerationResult> {
    const opened: string[] = [];
    const result = await this.runDirectMediaGenerationInner(
      req,
      provider,
      presets,
      metering,
      videoEditReferences,
      opened
    );
    const destination = destinationOf(req);
    if (!destination) return result;
    const userId = this.host.requireUserId();
    for (const id of opened) {
      try {
        await recordGenerationDestination(
          this.host.store,
          userId,
          id,
          destination,
          opened.length === 1 ? result.asset_ids : []
        );
      } catch (error) {
        this.host.logError("generation destination not recorded", error);
      }
    }
    return result;
  }

  private async runDirectMediaGenerationInner(
    req: DirectMediaGenerationRequest,
    provider: BaseProvider,
    presets: ReturnType<typeof compileMediaPresets>,
    metering: MediaMetering | undefined,
    videoEditReferences: VideoEditReferences | undefined,
    /** Every generation id this call opened. */
    opened: string[]
  ): Promise<DirectMediaGenerationResult> {
    const userId = this.host.requireUserId();
    const store = this.host.store;
    const variations = clampVariations(req.variations);

    req.signal?.throwIfAborted();
    // A take for a timeline clip (sidecar.md 3.4) is recorded with its clip
    // as the destination, so recovery adds the take when the live reply is
    // lost and the timeline can mark it attached.
    const clipEdit = req.mode === "video_edit" ? req.sourceContext : undefined;
    const destination = destinationOf(req);
    // With no project named, the take lands in the timeline's project folder.
    // The same holds for a take that targets a draft clip (timeline_context):
    // the daemon store has no folder to write to without the project.
    const timelineId = clipEdit?.sequenceId ?? req.timelineContext?.sequenceId;
    const projectId =
      req.projectId ??
      (timelineId
        ? ((await store.loadTimelineDocument?.({ userId, id: timelineId }))?.projectId ?? null)
        : null);
    const createRun = this.host.createRun ?? createGenerationRun;
    const { generate, seamAssetId, storeAsset, discardAsset } = createRun({
      store,
      durable: req.mode === "music" && req.music ? false : this.host.durable,
      callbacks: this.host.callbacks,
      presets,
      userId,
      providerId: req.provider,
      signal: req.signal,
      modelId: req.model,
      provider,
      origin: {
        surface: "rpc",
        request_id: req.requestId ?? null,
        ...(req.threadId && { thread_id: req.threadId })
      },
      workflowId: null,
      projectId,
      assetNamePrefix: req.mode,
      destination,
      // The row names the RPC mode the way it always did.
      nodeType: () => `direct.${req.mode}`,
      // The delegate's running total, read once the assets are stored, as the
      // row always recorded it: a fal-style delegate tracks nothing and the
      // estimate wins. A test double may be a bare object; only a real
      // provider tracks.
      receiptAfterPersist: () => {
        if (!metering) return null;
        const tracked =
          typeof provider.getTotalCost === "function"
            ? provider.getTotalCost()
            : 0;
        const stated = metering.statedCost(tracked);
        return stated ? { cost: stated } : null;
      },
      onGenerationId: (id) => {
        opened.push(id);
        metering?.generationIds.push(id);
      }
    });

    // Entity mentions in the prompt (`entity://<id>`, written by @-mention
    // pickers) expand against the library here: name inline, descriptor into
    // a Consistency references block, reference image routed into the
    // generation inputs below — the same rule node prompts get through
    // mapPromptAssetsToInputs. A mention that resolves to no entity drops.
    const { prompt, referenceImages, referenceNames } = videoEditReferences
      ? {
          prompt: videoEditReferences.prompt,
          referenceImages: [],
          referenceNames: []
        }
      : await expandEntitiesForGeneration(req.prompt, entityRefResolver(store, userId));
    // A video call takes the images named, so a provider with a reference
    // mode can mention each one in its prompt. Image modes take bare bytes.
    const videoReferences =
      req.mode === "video"
        ? await resolveNamedEntityReferences(
            store,
            userId,
            referenceImages,
            referenceNames
          )
        : [];
    const entityImageBytes =
      req.mode === "video"
        ? []
        : await resolveEntityReferenceImages(store, userId, referenceImages);

    // Image modes are pixel-addressed on several providers (GPT Image's
    // `size`): derive explicit dimensions from the resolution tier + aspect
    // ratio when the caller sent none — the same numbers the generation nodes
    // always computed. Caller-supplied pixels win.
    const imageSize =
      req.mode === "image" || req.mode === "image_edit"
        ? (resolveImageSize(req.resolution, req.aspectRatio) ?? undefined)
        : undefined;
    const width = req.width ?? imageSize?.width;
    const height = req.height ?? imageSize?.height;

    if (req.mode === "video") {
      const videoModel: ProviderVideoModel = {
        id: req.model,
        name: req.model,
        provider: req.provider
      };
      const videoParams = {
        prompt,
        aspect_ratio: req.aspectRatio ?? null,
        resolution: req.resolution ?? null,
        duration_seconds: req.durationSeconds ?? null
      };
      let generated: GenerationResult<Uint8Array>;
      if (req.capability === "reference_to_video") {
        const referenceImages = await resolveReferenceAssets(
          store,
          userId,
          req.referenceImages ?? [],
          "image"
        );
        const referenceVideos = await resolveReferenceAssets(
          store,
          userId,
          req.referenceVideos ?? [],
          "video"
        );
        generated = await generate(
          "reference_to_video",
          {
            ...videoParams,
            reference_images: referenceImages,
            reference_videos: referenceVideos,
            use_reference_video_audio: req.useReferenceVideoAudio
          },
          { mime: "video/mp4" },
          (abort) =>
            provider.referenceToVideo(
              { images: referenceImages, videos: referenceVideos },
              {
                model: videoModel,
                prompt,
                // Entity images follow the picked ones, each with its name.
                references: videoReferences,
                durationSeconds: req.durationSeconds ?? null,
                aspectRatio: req.aspectRatio ?? null,
                resolution: req.resolution ?? null,
                numInferenceSteps: req.numInferenceSteps ?? null,
                useReferenceVideoAudio: req.useReferenceVideoAudio,
                signal: abort
              }
            )
        );
      } else if (req.sourceAssetId) {
        // A source image turns the request into image-to-video: the image is
        // the frame the animation starts from.
        const sourceBytes = await retrieveSourceAssetBytes(
          store,
          userId,
          req.sourceAssetId
        );
        const i2vParams: ImageToVideoParams = {
          model: videoModel,
          prompt,
          references: videoReferences,
          aspectRatio: req.aspectRatio ?? null,
          resolution: req.resolution ?? null,
          durationSeconds: req.durationSeconds ?? null,
          numInferenceSteps: req.numInferenceSteps ?? null
        };
        generated = await generate(
          "image_to_video",
          { ...videoParams, images: [sourceBytes] },
          { mime: "video/mp4" },
          (abort) =>
            provider.imageToVideo(sourceBytes, { ...i2vParams, signal: abort })
        );
      } else {
        const params: TextToVideoParams = {
          model: videoModel,
          prompt,
          references: videoReferences,
          durationSeconds: req.durationSeconds ?? null,
          aspectRatio: req.aspectRatio ?? null,
          resolution: req.resolution ?? null,
          numInferenceSteps: req.numInferenceSteps ?? null
        };
        generated = await generate(
          "text_to_video",
          videoParams,
          { mime: "video/mp4" },
          (abort) => provider.textToVideo({ ...params, signal: abort })
        );
      }
      const assetId =
        seamAssetId(generated) ??
        (await storeAsset(generated.output, "video/mp4", "mp4"));
      return { asset_ids: [assetId] };
    }

    if (req.mode === "audio_to_video") {
      if (!req.sourceAssetId || !req.audioAssetId) {
        throw new Error("audio_to_video requires source_asset_id and audio_asset_id");
      }
      const source = await findAssetInfo(store, userId, req.sourceAssetId);
      const audio = await findAssetInfo(store, userId, req.audioAssetId);
      if (!source?.content_type.startsWith("image/") || !audio?.content_type.startsWith("audio/")) {
        throw new Error("Lipsync requires an owned image and audio asset");
      }
      const [imageBytes, audioBytes] = await Promise.all([
        retrieveSourceAssetBytes(store, userId, source.id),
        retrieveSourceAssetBytes(store, userId, audio.id)
      ]);
      const generated = await generate("lip_sync", {
        prompt, source_asset_id: source.id, audio_asset_id: audio.id,
        person_consent: req.personConsent, duration_seconds: req.durationSeconds
      }, { mime: "video/mp4" }, () => provider.lipSync(imageBytes, {
        model: { id: req.model, name: req.model, provider: req.provider },
        audio: audioBytes, visualMimeType: generationImageMime(source.content_type), audioMimeType: audio.content_type
      }));
      return { asset_ids: [seamAssetId(generated) ?? await storeAsset(generated.output, "video/mp4", "mp4")] };
    }

    if (req.mode === "video_edit" || req.mode === "video_extend") {
      if (!req.sourceAssetId) {
        throw new Error(`source_asset_id is required for ${req.mode}`);
      }
      const sourceBytes = await retrieveSourceAssetBytes(
        store,
        userId,
        req.sourceAssetId
      );
      const trim =
        this.host.trimVideoWindow ??
        (await import("@nodetool-ai/runtime/trim-video-window")).trimVideoWindow;
      const editSource = req.sourceContext
        ? await trim(
            sourceBytes,
            req.sourceContext.sourceStartMs,
            req.sourceContext.sourceEndMs
          )
        : sourceBytes;
      const videoModel: ProviderVideoModel = {
        id: req.model,
        name: req.model,
        provider: req.provider
      };
      if (req.mode === "video_extend") {
        if (!req.extensionMode || !req.durationSeconds) {
          throw new Error("Extension mode and duration are required.");
        }
        const params = {
          model: videoModel,
          prompt,
          mode: req.extensionMode,
          durationSeconds: req.durationSeconds
        };
        const generated = await generate(
          "extend_video",
          {
            prompt,
            video: editSource,
            mode: params.mode,
            duration_seconds: params.durationSeconds,
            source_context: req.sourceContext
          },
          { mime: "video/mp4" },
          (abort) => provider.extendVideo(editSource, { ...params, signal: abort })
        );
        const assetId =
          seamAssetId(generated) ??
          (await storeAsset(generated.output, "video/mp4", "mp4"));
        return { asset_ids: [assetId] };
      }
      const editParams: Record<string, unknown> = {
        prompt,
        strength: req.strength ?? null,
        duration_seconds: req.sourceContext
          ? req.sourceContext.timelineDurationMs / 1000
          : (req.durationSeconds ?? null),
        resolution: req.resolution ?? null,
        video: editSource
      };
      if (req.sourceContext) {
        editParams.source_context = req.sourceContext;
      }
      const references = videoEditReferences?.assetIds.length
        ? {
            referenceImages: videoEditReferences.images,
            referenceAssetIds: videoEditReferences.assetIds
          }
        : {};
      if (videoEditReferences?.assetIds.length) {
        editParams.reference_images = videoEditReferences.images;
        editParams.reference_asset_ids = videoEditReferences.assetIds;
      }
      const referenceProvenance = {
        referenceAssetIds: videoEditReferences?.assetIds ?? [],
        entityIds: videoEditReferences?.entityIds ?? []
      };
      editParams.entity_ids = referenceProvenance.entityIds;
      editParams.media_edit_references = referenceProvenance;
      if (req.sourceContext) {
        // The saved edit recovery composes the take from.
        editParams.media_edit = createMediaEditRequest({
          sourceContext: req.sourceContext,
          instruction: req.prompt,
          provider: req.provider,
          model: req.model,
          ...(req.strength !== undefined && { strength: req.strength }),
          ...(req.resolution !== undefined && { resolution: req.resolution }),
          referenceAssetIds: referenceProvenance.referenceAssetIds,
          entityIds: referenceProvenance.entityIds
        });
      }
      const generated = await generate(
        "video_to_video",
        editParams,
        { mime: "video/mp4" },
        (signal) =>
          provider.videoToVideo(editSource, {
            ...references,
            signal,
            model: videoModel,
            prompt,
            strength: req.strength ?? null,
            durationSeconds: req.sourceContext
              ? req.sourceContext.timelineDurationMs / 1000
              : (req.durationSeconds ?? null),
            resolution: req.resolution ?? null
          })
      );
      const assetId =
        seamAssetId(generated) ??
        (await storeAsset(generated.output, "video/mp4", "mp4"));
      const result: DirectMediaGenerationResult = { asset_ids: [assetId] };
      if (referenceProvenance.referenceAssetIds.length || referenceProvenance.entityIds.length) {
        result.media_edit_references = referenceProvenance;
      }
      return result;
    }

    if (req.mode === "music" && req.music) {
      return runMusicGeneration({
        store,
        userId,
        provider,
        providerId: req.provider,
        model: req.model,
        prompt,
        music: req.music,
        run: { generate, storeAsset, discardAsset }
      });
    }

    if (req.mode === "audio" || req.mode === "music") {
      const supportedFormats = new Set([
        "mp3",
        "wav",
        "flac",
        "ogg",
        "aac",
        "pcm"
      ]);
      const requestedFormat =
        req.audioFormat && supportedFormats.has(req.audioFormat)
          ? req.audioFormat
          : null;

      const audioGenerationId = randomUUID().replaceAll("-", "");
      const generated = await generate(
        req.mode === "music" ? "text_to_music" : "text_to_speech",
        req.mode === "music"
          ? { prompt, duration_seconds: req.durationSeconds }
          : {
              text: prompt,
              person_consent: req.personConsent,
              voice: req.voice,
              speed: req.speed,
              language: req.language,
              instructions: req.instructions,
              audio_format: requestedFormat
            },
        {},
        async (abort) => {
          const speech =
            req.mode === "music"
              ? await generateMusicBytes(
                  provider,
                  {
                    model: {
                      id: req.model,
                      name: req.model,
                      provider: req.provider
                    },
                    prompt,
                    durationSeconds: req.durationSeconds,
                    signal: abort
                  },
                  () => abort.aborted
                )
              : await generateSpeechBytes(
                  provider,
                  {
                    text: prompt,
                    model: req.model,
                    voice: req.voice,
                    speed: req.speed,
                    language: req.language,
                    instructions: req.instructions,
                    audioFormat: requestedFormat,
                    signal: abort
                  },
                  () => abort.aborted
                );
          if (!speech) {
            abort.throwIfAborted();
            throw new Error("Provider returned no audio data");
          }
          return {
            data: speech.bytes,
            mimeType: speech.mimeType,
            ext: speech.ext
          };
        },
        audioGenerationId
      );
      const seamId = seamAssetId(generated);
      const assetId =
        seamId ??
        (await storeAsset(
          generated.output.data,
          generated.output.mimeType,
          generated.output.ext
        ));
      if (!seamId) {
        await linkGenerationAssets(
          requireStoreMethods(store, LEDGER_METHODS, "link generation assets"),
          userId,
          [generated.id],
          [assetId]
        );
      }
      return { asset_ids: [assetId] };
    }

    const imageModel: ProviderImageModel = {
      id: req.model,
      name: req.model,
      provider: req.provider
    };

    if (req.mode === "svg_layering") {
      // One layered SVG per call: the sketch editor splits its top-level
      // groups into vector layers.
      const svgGenerated = await generate(
        "svg_layering",
        {
          prompt,
          aspect_ratio: req.aspectRatio ?? null,
          resolution: req.resolution ?? null,
          seed: req.seed ?? null,
          images: entityImageBytes
        },
        {},
        async (abort) => {
          const result = await provider.svgLayering({
            model: imageModel,
            prompt,
            images: entityImageBytes,
            aspectRatio: req.aspectRatio ?? null,
            resolution: req.resolution ?? null,
            seed: req.seed ?? null,
            signal: abort
          });
          return [result.data];
        }
      );
      const svgBytes = svgGenerated.output[0];
      if (!svgBytes) {
        throw new Error("The provider returned no SVG");
      }
      return {
        asset_ids: [
          seamAssetId(svgGenerated) ??
            (await storeAsset(svgBytes, "image/svg+xml", "svg"))
        ]
      };
    }

    let generated: GenerationResult<Uint8Array[]>;
    const explicitImageReferenceBytes =
      req.mode === "image" && req.referenceImages?.length
        ? await resolveReferenceAssets(
            store,
            userId,
            req.referenceImages,
            "image"
          )
        : [];
    const combinedImageReferenceBytes =
      req.mode === "image"
        ? [...explicitImageReferenceBytes, ...entityImageBytes]
        : [];
    const supportsImageReferences =
      req.mode === "image" && combinedImageReferenceBytes.length > 0
        ? await modelSupportsImageToImage(provider, req.model)
        : false;
    if (
      req.mode === "image" &&
      explicitImageReferenceBytes.length > 0 &&
      !supportsImageReferences
    ) {
      throw new Error(
        `${req.model} does not support reference images. Choose a model that supports image-to-image or remove the reference images.`
      );
    }
    const canRouteImageReferences =
      req.mode === "image" &&
      combinedImageReferenceBytes.length > 0 &&
      supportsImageReferences;
    const batchScope =
      req.mode === "image"
        ? await this.resolveBatchScope(userId, req)
        : undefined;
    if (canRouteImageReferences) {
      // Explicit reference images or a mentioned entity's reference images turn
      // image generation into an image-to-image call when the model supports
      // it. Text-only models that explicitly omit image_to_image reject
      // explicit references above and fall through to text_to_image for
      // entity-only prompts with the expanded Consistency references text.
      const params: ImageToImageParams = {
        model: imageModel,
        prompt,
        targetWidth: width ?? null,
        targetHeight: height ?? null,
        aspectRatio: req.aspectRatio ?? null,
        resolution: req.resolution ?? null,
        strength: req.strength ?? null,
        numInferenceSteps: req.numInferenceSteps ?? null,
        seed: req.seed ?? null,
        ...(batchScope !== undefined && { batchScope })
      };
      generated = await generate(
        "image_to_image",
        {
          prompt,
          target_width: width ?? null,
          target_height: height ?? null,
          aspect_ratio: req.aspectRatio ?? null,
          resolution: req.resolution ?? null,
          strength: req.strength ?? null,
          num_images: variations,
          images: combinedImageReferenceBytes,
          ...(batchScope !== undefined && { batch_scope: batchScope })
        },
        {},
        (abort) =>
          provider.imageToImages(
            combinedImageReferenceBytes,
            { ...params, signal: abort },
            variations
          )
      );
    } else if (req.mode === "image") {
      await assertTextToImageModel(provider, req.model);
      const params: TextToImageParams = {
        model: imageModel,
        prompt,
        width,
        height,
        aspectRatio: req.aspectRatio ?? null,
        resolution: req.resolution ?? null,
        seed: req.seed ?? null,
        ...(batchScope !== undefined && { batchScope })
      };
      generated = await generate(
        "text_to_image",
        {
          prompt,
          width,
          height,
          aspect_ratio: req.aspectRatio ?? null,
          resolution: req.resolution ?? null,
          seed: req.seed ?? null,
          num_images: variations,
          ...(batchScope !== undefined && { batch_scope: batchScope })
        },
        {},
        (abort) =>
          provider.textToImages({ ...params, signal: abort }, variations)
      );
    } else if (req.mode === "upscale" || req.mode === "outpaint") {
      if (!req.sourceAssetId) {
        throw new Error(`source_asset_id is required for ${req.mode}`);
      }
      const sourceBytes = await retrieveSourceAssetBytes(
        store,
        userId,
        req.sourceAssetId
      );
      const hint = prompt.trim() || null;
      if (req.mode === "upscale") {
        generated = await generate(
          "upscale_image",
          { prompt: hint, scale: req.scale ?? null, image: sourceBytes },
          {},
          async (abort) => [
            await provider.upscaleImage(sourceBytes, {
              model: imageModel,
              scale: req.scale ?? null,
              prompt: hint,
              seed: req.seed ?? null,
              signal: abort
            })
          ]
        );
      } else {
        if (!req.padding && !req.aspectRatio) {
          throw new Error("padding or aspect_ratio is required for outpaint");
        }
        generated = await generate(
          "outpaint_image",
          {
            prompt: hint,
            padding: req.padding ?? null,
            aspect_ratio: req.aspectRatio ?? null,
            images: [sourceBytes]
          },
          {},
          async (abort) => [
            await provider.outpaintImage([sourceBytes], {
              model: imageModel,
              prompt: hint,
              padding: req.padding ?? null,
              aspectRatio: req.aspectRatio ?? null,
              seed: req.seed ?? null,
              signal: abort
            })
          ]
        );
      }
    } else if (req.mode === "inpaint") {
      if (!req.sourceAssetId) {
        throw new Error("source_asset_id is required for inpaint");
      }
      if (!req.maskAssetId) {
        throw new Error("mask_asset_id is required for inpaint");
      }
      const [sourceEntry, maskEntry] = await readOwnedAssets(store, userId, [
        { id: req.sourceAssetId, role: "Source" },
        { id: req.maskAssetId, role: "Mask" }
      ]);
      const maskBytes = maskEntry.bytes;
      const sourceBytes = await generationImageBytes(
        sourceEntry.bytes,
        sourceEntry.asset.content_type
      );
      const params: InpaintingParams = {
        model: imageModel,
        prompt,
        targetWidth: req.width ?? null,
        targetHeight: req.height ?? null,
        aspectRatio: req.aspectRatio ?? null,
        resolution: req.resolution ?? null,
        strength: req.strength ?? null,
        numInferenceSteps: req.numInferenceSteps ?? null,
        mask: maskBytes
      };
      generated = await generate(
        "inpainting",
        {
          prompt,
          target_width: req.width ?? null,
          target_height: req.height ?? null,
          strength: req.strength ?? null,
          num_images: variations,
          images: [sourceBytes],
          mask: maskBytes
        },
        {},
        (abort) =>
          provider.inpaintImages(
            [sourceBytes],
            { ...params, signal: abort },
            variations
          )
      );
    } else {
      if (!req.sourceAssetId) {
        throw new Error("source_asset_id is required for image_edit");
      }
      const sourceEntry = await readOwnedAsset(store, userId, {
        id: req.sourceAssetId,
        role: "Source"
      });
      const sourceBytes = await generationImageBytes(
        sourceEntry.bytes,
        sourceEntry.asset.content_type
      );
      // Style or subject references ride after the source, so a
      // multi-image edit model reads the first image as the one to change.
      const referenceBytes = await resolveReferenceAssets(
        store,
        userId,
        req.referenceImages ?? [],
        "image"
      );
      const editImages = [sourceBytes, ...referenceBytes, ...entityImageBytes];
      const params: ImageToImageParams = {
        model: imageModel,
        prompt,
        targetWidth: width ?? null,
        targetHeight: height ?? null,
        aspectRatio: req.aspectRatio ?? null,
        resolution: req.resolution ?? null,
        strength: req.strength ?? null,
        numInferenceSteps: req.numInferenceSteps ?? null,
        seed: req.seed ?? null
      };
      generated = await generate(
        "image_to_image",
        {
          prompt,
          target_width: width ?? null,
          target_height: height ?? null,
          aspect_ratio: req.aspectRatio ?? null,
          resolution: req.resolution ?? null,
          strength: req.strength ?? null,
          num_inference_steps: req.numInferenceSteps ?? null,
          num_images: variations,
          images: editImages
        },
        {},
        (abort) =>
          provider.imageToImages(
            editImages,
            { ...params, signal: abort },
            variations
          )
      );
    }

    const assetIds: string[] = [];
    const outputBuffers =
      getAttachedGenerationOutputs(generated.output)?.map(
        (entry) => entry.bytes
      ) ?? generated.output;
    for (const [index, bytes] of outputBuffers.entries()) {
      const mimeType = detectImageMime(bytes);
      assetIds.push(
        seamAssetId(generated, index) ??
          (await storeAsset(
            bytes,
            mimeType,
            IMAGE_MIME_TO_EXT[mimeType] ?? "png"
          ))
      );
    }
    return { asset_ids: assetIds };
  }

  /**
   * Transcribe a stored audio asset to word-level caption timing. Mirrors the
   * provider path used by the ASR node but skips the workflow machinery — the
   * caller (Studio transcript beats) wants `{ word, startMs, endMs }[]` back in
   * one shot. Timestamps are returned in milliseconds relative to the start of
   * the audio.
   */
  /**
   * Build the authoritative batch coalescing scope for a multi-shot storyboard
   * still render. Never trusts a raw client scope or an unverified board id:
   * binds the authenticated `userId`, an authoritatively established storyboard
   * id (ownership-checked via `store.getStoryboard`, or a server-constructed
   * `storyboard_keyframe` destination when consistent), and the client
   * `batchId`. Returns `undefined` (unscoped) whenever board ownership cannot
   * be authoritatively established or identifiers conflict.
   */
  private async resolveBatchScope(
    userId: string,
    req: DirectMediaGenerationRequest
  ): Promise<string | undefined> {
    if (req.mode !== "image") {
      return undefined;
    }
    const batchId = req.batchId?.trim();
    if (!batchId || batchId.length > 128) {
      return undefined;
    }
    const clientBoardId = req.storyboardId?.trim() || undefined;
    const destinationBoardId =
      req.destination?.target_type === "storyboard_keyframe"
        ? req.destination.document_id?.trim() || undefined
        : undefined;
    if (
      (clientBoardId && clientBoardId.length > 128) ||
      (destinationBoardId && destinationBoardId.length > 128)
    ) {
      return undefined;
    }
    if (
      req.destination &&
      req.destination.target_type !== "storyboard_keyframe"
    ) {
      return undefined;
    }
    if (
      clientBoardId &&
      destinationBoardId &&
      clientBoardId !== destinationBoardId
    ) {
      return undefined;
    }
    const candidateBoardId = destinationBoardId ?? clientBoardId;
    if (!candidateBoardId) {
      return undefined;
    }
    let canonicalBoardId: string;
    if (this.host.store.getStoryboard) {
      const board = await this.host.store.getStoryboard({
        userId,
        id: candidateBoardId
      });
      if (!board) {
        return undefined;
      }
      canonicalBoardId = board.id.trim() || candidateBoardId;
      if (destinationBoardId && canonicalBoardId !== destinationBoardId) {
        return undefined;
      }
    } else if (destinationBoardId) {
      canonicalBoardId = destinationBoardId;
    } else {
      return undefined;
    }
    return `storyboard:${encodeURIComponent(userId)}:${encodeURIComponent(canonicalBoardId)}:${encodeURIComponent(batchId)}`;
  }

  /** Throw the quota refusal as the call's error, so the caller sees why. */
  private async requireQuota(
    userId: string,
    needs: readonly GenerationQuotaNeed[]
  ): Promise<void> {
    if (!this.host.quota) return;
    const decision = await this.host.quota.admit(userId, needs);
    if (!decision.allowed) throw new Error(decision.reason);
  }

  /** The catalog price of a direct media request, or 0 when it has none. */
  private estimateMediaUsd(req: DirectMediaGenerationRequest): number {
    const variations = clampVariations(req.variations);
    const unit = getModelUnitPrice(
      { id: req.model, provider: req.provider },
      extractPricingParams({
        resolution: req.resolution,
        duration_seconds: req.durationSeconds,
        width: req.width,
        height: req.height
      })
    );
    return unit && !unit.declined && isFiniteNumber(unit.unit_price)
      ? unit.unit_price * variations
      : 0;
  }

  async runDirectTranscription(req: {
    provider: string;
    model: string;
    assetId: string;
    language?: string;
  }): Promise<{
    text: string;
    words: Array<{ word: string; startMs: number; endMs: number }>;
  }> {
    if (!this.host.resolveProvider) {
      throw new Error("No provider resolver configured");
    }
    if (!req.model) {
      throw new Error("model is required");
    }
    if (!req.assetId) {
      throw new Error("asset_id is required");
    }

    const userId = this.host.requireUserId();
    if (req.provider === "nodetool") {
      const creditDecision = await this.admitSpend(userId, 0, [req.model]);
      if (!creditDecision.allowed) {
        throw new Error(creditDecision.reason);
      }
    } else {
      await this.requireQuota(userId, [{ kind: "media", provider: req.provider }]);
    }
    const { bytes } = await readOwnedAsset(this.host.store, userId, {
      id: req.assetId,
      role: "Audio"
    });

    // Providers cap the upload (25 MB at OpenAI and OpenRouter): a long WAV
    // or a video goes as compact speech audio, timed as the source is. The
    // transcribe_audio capability takes the same step.
    const provider = await this.resolveProvider(req.provider, userId);
    const { transcribeSpeech } = await import("@nodetool-ai/runtime/speech-audio");
    const result = await transcribeSpeech(bytes, (audio) =>
      provider.automaticSpeechRecognition({
        audio,
        model: req.model,
        language: req.language,
        word_timestamps: true
      })
    );

    // Metered provider: record what the delegate tracked so the spend lands
    // in the ledger the balance is computed from. Best-effort, never throws.
    if (req.provider === "nodetool" && provider.getTotalCost() > 0) {
      try {
        await this.recordCost(userId, {
          provider: "nodetool",
          model: req.model,
          node_type: "direct.transcription",
          cost: provider.getTotalCost(),
          currency: "USD",
          workflow_id: null,
          node_id: "",
          status: "completed"
        });
      } catch (err) {
        this.host.logError(
          "direct transcription cost persistence failed",
          err
        );
      }
    }

    const words = result.chunks
      .map((chunk) => ({
        word: chunk.text.trim(),
        startMs: Math.round(chunk.timestamp[0] * 1000),
        endMs: Math.round(chunk.timestamp[1] * 1000)
      }))
      .filter((w) => w.word.length > 0);

    return { text: result.text, words };
  }
}
