/**
 * One-shot model calls that skip the chat thread and the workflow runner. The
 * streamed `inference` command runs here. The direct text, media and
 * transcription handlers live in `@nodetool-ai/generation-services`, and this
 * file calls them with the full server's store port, gates and checks.
 */
import { randomUUID } from "node:crypto";
import { createLogger } from "@nodetool-ai/config";
import {
  DirectGenerationService,
  entityRefResolver as portEntityRefResolver,
  estimateDirectTextSpend,
  referenceAssetId,
  resolveEntityReferenceImages as portResolveEntityReferenceImages,
  resolveNamedEntityReferences as portResolveNamedEntityReferences,
  retrieveSourceAssetBytes as portRetrieveSourceAssetBytes,
  type DirectGenerationHost,
  type DirectMediaGenerationRequest,
  type DirectMediaGenerationResult,
  type DirectTextGenerationRequest
} from "@nodetool-ai/generation-services";
import {
  Prediction,
  Project,
  TimelineSequence,
  assertStoryboardClipGenerationAllowed,
  findFinishResourceIds
} from "@nodetool-ai/models";
import { isToolCall } from "@nodetool-ai/runtime";
import type {
  Message as ProviderMessage,
  MessageContent,
  NamedReferenceImage,
  PromptAssetRef,
  ProviderTool
} from "@nodetool-ai/runtime";
import { admitSpend, releaseSpend, reserveSpend } from "../credit-gate.js";
import { admitQuota } from "../quota-gate.js";
import { isString } from "../lib/wire-values.js";
import type { ClientSession } from "./client-session.js";
import {
  createGenerationRun,
  serverDurableGenerations,
  serverGenerationCallbacks
} from "./media-generation.js";
import { resolveSessionModelInterfaces } from "./model-interfaces.js";

const log = createLogger("nodetool.websocket.runner");

export {
  estimateDirectTextSpend,
  type DirectMediaGenerationRequest,
  type DirectMediaGenerationResult,
  type DirectMediaSourceContext,
  type DirectTextContent,
  type DirectTextGenerationRequest
} from "@nodetool-ai/generation-services";

/**
 * Entity-mention resolver over the server's assets, scoped to one user. Backs
 * `expandEntitiesForGeneration` on every direct-generation surface.
 */
export function entityRefResolver(
  userId: string
): ReturnType<typeof portEntityRefResolver> {
  return portEntityRefResolver(resolveSessionModelInterfaces(userId), userId);
}

/**
 * Resolve entity reference images with their entity names. An image that can
 * no longer be read drops, together with its name.
 */
export function resolveNamedEntityReferences(
  userId: string,
  refs: PromptAssetRef[],
  names: readonly string[]
): Promise<NamedReferenceImage[]> {
  return portResolveNamedEntityReferences(
    resolveSessionModelInterfaces(userId),
    userId,
    refs,
    names
  );
}

/**
 * Resolve entity-derived reference images to provider input bytes. A ref
 * whose asset is gone (or reads back empty) contributes nothing.
 */
export function resolveEntityReferenceImages(
  userId: string,
  refs: PromptAssetRef[]
): Promise<Uint8Array[]> {
  return portResolveEntityReferenceImages(
    resolveSessionModelInterfaces(userId),
    userId,
    refs
  );
}

/**
 * Read one owned asset's bytes, with the descriptive errors the generation
 * paths surface verbatim to callers.
 */
export function retrieveSourceAssetBytes(
  userId: string,
  assetId: string
): Promise<Uint8Array> {
  return portRetrieveSourceAssetBytes(
    resolveSessionModelInterfaces(userId),
    userId,
    assetId
  );
}

/**
 * What the handler needs from the connection beyond {@link ClientSession}.
 */
export interface DirectInferenceDeps {
  /** Provider and model a request that names neither falls back to. */
  defaults: { provider: string; model: string };
  /**
   * The connection's current chat/inference turn seq. `handleInference`
   * compares the seq it was started with against this one at every yield, so
   * a superseding turn or a `stop` discards the rest of the stream.
   */
  currentRequestSeq: () => number;
  /**
   * Register an abort controller and hand back its deregistration. Backed by
   * the host's `rpcAborts` set, so `stop` and disconnect interrupt a model
   * that is still generating instead of billing for an answer nobody reads.
   */
  registerAbort: (controller: AbortController) => () => void;
}

/**
 * One-shot model calls that skip the chat thread and the workflow runner:
 * the streamed `inference` command, and the direct text / media / speech
 * generation the sketch, timeline and Studio surfaces drive over RPC.
 */
export class DirectInferenceHandler {
  constructor(
    private readonly session: ClientSession,
    private readonly deps: DirectInferenceDeps
  ) {}

  /** The full server's side of the direct generation handlers. */
  private generationHost(): DirectGenerationHost {
    const session = this.session;
    const resolveProvider = session.resolveProvider;
    const store = resolveSessionModelInterfaces(session.userId);
    return {
      store,
      requireUserId: () => session.requireUserId(),
      resolveProvider: resolveProvider
        ? (providerId, userId) => resolveProvider(providerId, userId)
        : undefined,
      registerAbort: this.deps.registerAbort,
      logError: (message, error) => session.logError(message, error),
      spend: {
        admit: (userId, estimatedUsd, models) =>
          admitSpend(userId, estimatedUsd, models),
        reserve: (userId, key, estimatedUsd) =>
          reserveSpend(userId, key, estimatedUsd),
        release: (userId, key) => releaseSpend(userId, key)
      },
      quota: { admit: (userId, needs) => admitQuota(userId, needs) },
      assertProjectOwned: async (userId, projectId) => {
        await Project.requireOwned(userId, projectId);
      },
      assertTimelineGenerationAllowed,
      callbacks: serverGenerationCallbacks(),
      durable: serverDurableGenerations(),
      createRun: (options) =>
        createGenerationRun({ ...options, store: options.store ?? store })
    };
  }

  private generations(): DirectGenerationService {
    return new DirectGenerationService(this.generationHost());
  }

  async handleInference(
    data: Record<string, unknown>,
    requestSeq: number,
    signal?: AbortSignal
  ): Promise<void> {
    const providerId = isString(data.provider)
      ? data.provider
      : this.deps.defaults.provider;
    const model = isString(data.model) ? data.model : this.deps.defaults.model;
    const rawMessages = Array.isArray(data.messages) ? data.messages : [];
    log.debug("Inference request", {
      model,
      provider: providerId,
      messages: rawMessages.length
    });

    const messages: ProviderMessage[] = rawMessages.map((m) => {
      const msg = m as Record<string, unknown>;
      return {
        role: (isString(msg.role)
          ? msg.role
          : "user") as ProviderMessage["role"],
        content: isString(msg.content)
          ? msg.content
          : Array.isArray(msg.content)
            ? (msg.content as MessageContent[])
            : "",
        toolCallId: isString(msg.toolCallId) ? msg.toolCallId : null,
        toolCalls: Array.isArray(msg.toolCalls)
          ? (msg.toolCalls as Array<{
              id: string;
              name: string;
              args: Record<string, unknown>;
            }>)
          : null,
        threadId: null
      };
    });

    if (!this.session.resolveProvider) {
      await this.session.send({
        type: "error",
        message: "No provider resolver configured"
      });
      return;
    }

    const rawTools = Array.isArray(data.tools) ? data.tools : [];
    const tools: ProviderTool[] = rawTools
      .map((t) => {
        const tool = t as Record<string, unknown>;
        return {
          name: isString(tool.name) ? tool.name : "",
          description: isString(tool.description)
            ? tool.description
            : undefined,
          inputSchema:
            typeof tool.inputSchema === "object"
              ? (tool.inputSchema as Record<string, unknown>)
              : undefined
        };
      })
      .filter((t) => t.name.length > 0);

    const userId = this.session.requireUserId();
    const quota = await admitQuota(userId, [
      { kind: "tokens", provider: providerId }
    ]);
    if (!quota.allowed) {
      await this.session.send({ type: "error", message: quota.reason });
      return;
    }

    let reservationKey: string | null = null;
    if (providerId === "nodetool") {
      const estimatedUsd = estimateDirectTextSpend({
        provider: providerId,
        model,
        messages
      });
      const decision = await admitSpend(userId, estimatedUsd, [model]);
      if (!decision.allowed) {
        await this.session.send({ type: "error", message: decision.reason });
        return;
      }
      reservationKey = `inference:${randomUUID()}`;
      reserveSpend(userId, reservationKey, estimatedUsd);
    }

    try {
      const provider = await this.session.resolveProvider(providerId, userId);
      try {
        for await (const item of provider.generateMessagesTraced({
          messages,
          model,
          tools: tools.length > 0 ? tools : undefined,
          signal
        })) {
          if (requestSeq !== this.deps.currentRequestSeq()) break; // cancelled
          if (isToolCall(item)) {
            log.info("Tool call", { tool: item.name, args: item.args });
            await this.session.send({
              type: "tool_call",
              id: item.id,
              name: item.name,
              args: item.args,
              seq: requestSeq
            });
          } else if (item.type === "chunk") {
            await this.session.send({ ...item, seq: requestSeq });
          }
        }
      } finally {
        if (providerId === "nodetool" && typeof provider.getTotalCost === "function") {
          const cost = provider.getTotalCost();
          if (cost > 0) {
            try {
              await Prediction.create<Prediction>({
                user_id: userId,
                provider: "nodetool",
                model,
                node_type: "direct.inference",
                cost,
                currency: "USD",
                billing_unit: "tokens",
                quantity: 1,
                workflow_id: null,
                node_id: "",
                status: "completed"
              });
            } catch (err) {
              this.session.logError("direct inference cost persistence failed", err);
            }
          }
        }
      }

      if (requestSeq === this.deps.currentRequestSeq()) {
        log.debug("Inference complete");
        await this.session.send({ type: "inference_done", seq: requestSeq });
      }
    } finally {
      if (reservationKey !== null) {
        releaseSpend(userId, reservationKey);
      }
    }
  }

  /**
   * Run a one-shot text generation and return the answer — no chat thread, no
   * job row, no workflow. See `DirectGenerationService.runDirectTextGeneration`.
   */
  runDirectTextGeneration(
    req: DirectTextGenerationRequest
  ): Promise<{ text: string; data: Record<string, unknown> | null }> {
    return this.generations().runDirectTextGeneration(req);
  }

  /**
   * Run a one-shot media-generation request and return the produced asset
   * ids. See `DirectGenerationService.runDirectMediaGeneration`.
   */
  runDirectMediaGeneration(
    req: DirectMediaGenerationRequest
  ): Promise<DirectMediaGenerationResult> {
    return this.generations().runDirectMediaGeneration(req);
  }

  /**
   * Transcribe a stored audio asset to word-level caption timing. See
   * `DirectGenerationService.runDirectTranscription`.
   */
  runDirectTranscription(req: {
    provider: string;
    model: string;
    assetId: string;
    language?: string;
  }): Promise<{
    text: string;
    words: Array<{ word: string; startMs: number; endMs: number }>;
  }> {
    return this.generations().runDirectTranscription(req);
  }
}

/** Capability a storyboard clip is guarded against for a given request. */
function generationCapability(req: DirectMediaGenerationRequest): Parameters<typeof assertStoryboardClipGenerationAllowed>[3] {
  switch (req.mode) {
    case "video":
      return req.capability ?? (req.sourceAssetId ? "image_to_video" : "text_to_video");
    case "video_edit":
    case "video_extend":
      return "video_to_video";
    case "image_edit":
    case "inpaint":
    case "upscale":
    case "outpaint":
      return "image_to_image";
    default:
      return "text_to_image";
  }
}

/** Resolve protection from authorized persisted documents, never client-reported policy. */
export async function assertTimelineGenerationAllowed(userId: string, req: DirectMediaGenerationRequest, resolvedReferenceIds: readonly string[] = []): Promise<void> {
  const context = req.timelineContext ?? (req.sourceContext ? { sequenceId: req.sourceContext.sequenceId, sourceClipId: req.sourceContext.clipId } : undefined);
  if (!context) { return; }
  const sequenceIds = await findFinishResourceIds("timeline", context.sequenceId, userId, req.projectId ?? undefined);
  if (!req.timelineContext && sequenceIds.length === 0) { return; }
  if (sequenceIds.length !== 1) { throw new Error("Timeline generation context was not found uniquely in the caller's project."); }
  const sequence = await TimelineSequence.findById(sequenceIds[0]);
  if (!sequence || sequence.user_id !== userId || (req.projectId && req.projectId !== sequence.project_id)) {
    throw new Error("Timeline generation context was not found in the caller's project.");
  }
  const clips = sequence.toDocument().clips;
  const resolveClip = (id: string) => {
    const matches = clips.filter(clip => clip.id === id || (/^[a-f0-9]{12}$/.test(id) && clip.id.startsWith(id)));
    if (matches.length > 1) { throw new Error("Timeline generation clip prefix is ambiguous."); }
    return matches[0];
  };
  const source = context.sourceClipId ? resolveClip(context.sourceClipId) : undefined;
  if (context.sourceClipId && (!source || source.currentAssetId !== req.sourceAssetId)) {
    throw new Error("Timeline generation source changed or was not found. Save and retry.");
  }
  const target = context.targetClipId ? resolveClip(context.targetClipId) : undefined;
  const referencedAssets = new Set([
    ...(req.referenceAssetIds ?? []),
    ...resolvedReferenceIds,
    ...(req.referenceImages ?? []).map(ref => referenceAssetId(ref, "image")),
    ...(req.referenceVideos ?? []).map(ref => referenceAssetId(ref, "video"))
  ]);
  const referencedClips = clips.filter(clip => clip.currentAssetId && referencedAssets.has(clip.currentAssetId));
  const capability = generationCapability(req);
  for (const clip of [source, target, ...referencedClips]) {
    if (clip?.storyboardBoardId) {
      await assertStoryboardClipGenerationAllowed(userId, sequence.project_id, clip, capability);
    }
  }
}
