/**
 * Centralized cost calculation for all AI providers — in real US dollars.
 *
 * Token and embedding pricing comes from `@pydantic/genai-prices` (the bundled,
 * community-maintained price catalog), so chat/LLM costs track each provider's
 * published per-token rates exactly, including prompt-cache discounts and
 * tiered (context-length) pricing. No markup is applied.
 *
 * A small local table covers the modalities genai-prices does not price per
 * token — image generation (per image), speech-to-text (per minute),
 * text-to-speech (per 1k characters) and 3D generation (per task). Those values
 * are the providers' list prices in USD.
 *
 * Usage:
 *    import { CostCalculator, UsageInfo } from "./cost-calculator.js";
 *    const cost = CostCalculator.calculate("gpt-4o-mini", { inputTokens: 1000, outputTokens: 500 }, "openai");
 */

import {
  calcPrice,
  type Provider as GenaiProvider,
  type Usage
} from "@pydantic/genai-prices";
import { createLogger } from "@nodetool-ai/config";
import {
  GENAI_PROVIDER_MAP,
  LOCAL_FREE_PROVIDERS,
  PROVIDER_IDS,
  type ProviderId
} from "@nodetool-ai/protocol";
import { FAKE_APP_GREETING_MODEL } from "./fake-app-greeting.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic text, not a behavioural contract.
const log = createLogger("nodetool.runtime.cost");

export enum CostType {
  TOKEN_BASED = "token_based",
  EMBEDDING = "embedding",
  CHARACTER_BASED = "character_based",
  DURATION_BASED = "duration_based",
  IMAGE_BASED = "image_based",
  VIDEO_BASED = "video_based",
  /** Flat per-task cost, e.g. 3D generation APIs billed per submitted job. */
  TASK_BASED = "task_based"
}

export interface PricingTier {
  costType: CostType;
  /** USD per 1000 characters (CostType.CHARACTER_BASED). */
  per1kChars?: number;
  /** USD per minute of audio (CostType.DURATION_BASED). */
  perMinute?: number;
  /** USD per generated image (CostType.IMAGE_BASED). */
  perImage?: number;
  /** USD per second of video (CostType.VIDEO_BASED). */
  perSecondVideo?: number;
  /** USD per submitted task (CostType.TASK_BASED). */
  perTask?: number;
}

/**
 * Local pricing for non-token modalities, in USD (provider list prices).
 * Token/embedding models are intentionally absent — those are priced via
 * `@pydantic/genai-prices`.
 */
export const PRICING_TIERS: Record<string, PricingTier> = {
  // OpenAI gpt-image-1 — per generated 1024² image, by quality.
  imageGptLow: { costType: CostType.IMAGE_BASED, perImage: 0.011 },
  imageGptMedium: { costType: CostType.IMAGE_BASED, perImage: 0.042 },
  imageGptHigh: { costType: CostType.IMAGE_BASED, perImage: 0.167 },
  // Whisper / Speech-to-Text — per minute.
  whisperStandard: { costType: CostType.DURATION_BASED, perMinute: 0.006 },
  whisperLowCost: { costType: CostType.DURATION_BASED, perMinute: 0.003 },
  // Meta Muse Voice Transcribe — $0.18 per hour of audio.
  // Source: https://dev.meta.ai/docs/speech-to-text
  museVoiceTranscribe: { costType: CostType.DURATION_BASED, perMinute: 0.003 },
  // Meta Muse Image — $0.01 per generated image.
  // Source: https://dev.meta.ai/docs/image-generation
  museImage: { costType: CostType.IMAGE_BASED, perImage: 0.01 },
  // Meta Muse Video 2 — $0.08 per second of input and output video, 720p.
  // Source: https://openrouter.ai/meta/muse-video-2 (Meta provider row) and
  // https://fal.ai/models/meta/muse-video-2/text-to-video (2026-12-17).
  museVideo: { costType: CostType.VIDEO_BASED, perSecondVideo: 0.08 },
  // TTS / Text-to-Speech — per 1000 characters.
  // tts-1 = $15/1M chars ($0.015/1k); tts-1-hd = $30/1M chars ($0.03/1k).
  ttsHd: { costType: CostType.CHARACTER_BASED, per1kChars: 0.015 },
  ttsUltraHd: { costType: CostType.CHARACTER_BASED, per1kChars: 0.03 },
  // gpt-4o-mini-tts is natively token-based (text in + audio out); OpenAI's
  // own estimate is ~$0.015/min of audio. Approximated here per-1k-chars
  // (~1 min ≈ 900–1000 chars) since the TTS call meters characters, not tokens.
  ttsGpt4oMini: { costType: CostType.CHARACTER_BASED, per1kChars: 0.015 },

  // --- 3D generation (TASK_BASED) — USD per task ---
  // Pricing sources (verify on each pricing change):
  //   Meshy:  https://www.meshy.ai/pricing
  //   Rodin:  https://hyperhuman.deemos.com/rodin
  // "Preview" = shape-only (fast); "Textured" = preview + refine (PBR textures).
  // https://docs.meshy.ai/en/api/pricing — 20 credits for mesh only, 30 with textures.
  // https://www.meshy.ai/pricing — estimate at $20 per 1,000 Pro credits.
  meshyLatestMeshTier: { costType: CostType.TASK_BASED, perTask: 0.4 },
  meshyLatestTexturedTier: { costType: CostType.TASK_BASED, perTask: 0.6 },
  meshy4TextPreviewTier: { costType: CostType.TASK_BASED, perTask: 0.42 },
  meshy4TextTexturedTier: { costType: CostType.TASK_BASED, perTask: 1.47 },
  meshy4ImageTier: { costType: CostType.TASK_BASED, perTask: 0.42 },
  meshy3TurboTextPreviewTier: { costType: CostType.TASK_BASED, perTask: 0.21 },
  meshy3TurboTextTexturedTier: { costType: CostType.TASK_BASED, perTask: 0.74 },
  meshy3TurboImageTier: { costType: CostType.TASK_BASED, perTask: 0.21 },
  rodinGen1Tier: { costType: CostType.TASK_BASED, perTask: 0.8 },
  rodinGen1TurboTier: { costType: CostType.TASK_BASED, perTask: 0.5 },
  rodinSketchTier: { costType: CostType.TASK_BASED, perTask: 0.3 }
};

/**
 * Model ID to tier mapping for the local (non-token) pricing table.
 * Keys are "provider:modelId". Token/embedding models are priced via
 * genai-prices and are deliberately not listed here.
 */
export const MODEL_TO_TIER: Record<string, string> = {
  // Whisper / Speech-to-Text
  "openai:whisper-1": "whisperStandard",
  "openai:gpt-4o-transcribe": "whisperStandard",
  "openai:gpt-4o-mini-transcribe": "whisperLowCost",
  "meta:muse-voice-transcribe-1.0": "museVoiceTranscribe",
  // Meta Muse Image
  "meta:muse-image-1.0": "museImage",
  // Meta Muse Image 2 — $0.01 per image (https://openrouter.ai/meta/muse-image-2)
  "meta:muse-image-2.0": "museImage",
  // Meta Muse Video 2
  "meta:muse-video-2.0": "museVideo",
  // TTS / Text-to-Speech
  "openai:gpt-4o-mini-tts": "ttsGpt4oMini",
  "openai:tts-1": "ttsHd",
  "openai:tts-1-hd": "ttsUltraHd",
  // Meshy 3D generation — text tier is textured (preview + refine); image is single-step
  "meshy:latest": "meshyLatestTexturedTier",
  "meshy:latest-preview": "meshyLatestMeshTier",
  "meshy:latest-image": "meshyLatestTexturedTier",
  "meshy:meshy-4": "meshy4TextTexturedTier",
  "meshy:meshy-4-preview": "meshy4TextPreviewTier",
  "meshy:meshy-4-image": "meshy4ImageTier",
  "meshy:meshy-3-turbo": "meshy3TurboTextTexturedTier",
  "meshy:meshy-3-turbo-preview": "meshy3TurboTextPreviewTier",
  "meshy:meshy-3-turbo-image": "meshy3TurboImageTier",
  // Rodin 3D generation
  "rodin:rodin-gen-1": "rodinGen1Tier",
  "rodin:rodin-gen-1-turbo": "rodinGen1TurboTier",
  "rodin:rodin-sketch": "rodinSketchTier"
};

export interface UsageInfo {
  /**
   * Total prompt/input tokens, **inclusive** of `cachedTokens` and
   * `cacheWriteTokens`. This matches the `@pydantic/genai-prices` contract,
   * which derives the full-price text input as
   * `inputTokens - cachedTokens - cacheWriteTokens`. Providers whose API
   * reports the uncached portion separately (e.g. Anthropic) must add the
   * cache read/write counts back in before populating this field.
   */
  inputTokens?: number;
  outputTokens?: number;
  /** Text tokens supplied to an image model. */
  inputTextTokens?: number;
  /** Image tokens supplied to an image model. */
  inputImageTokens?: number;
  /** Image tokens generated by an image model. */
  outputImageTokens?: number;
  /** Cache-read (hit) tokens — a subset of {@link inputTokens}, priced at a discount. */
  cachedTokens?: number;
  /** Cache-write (creation) tokens — a subset of {@link inputTokens}, priced at a premium. */
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  inputCharacters?: number;
  durationSeconds?: number;
  imageCount?: number;
  /** Requested image quality (`low` | `medium` | `high`) for per-image pricing. */
  imageQuality?: string;
  videoSeconds?: number;
  /** Number of tasks submitted (for CostType.TASK_BASED providers). */
  taskCount?: number;
}

/**
 * Token prices for models the bundled genai-prices catalog does not list yet,
 * keyed by genai-prices provider id. Consulted only when the catalog has no
 * price, so a catalog update takes over without a code change. Remove an
 * entry once the bundled catalog prices the model.
 */
export const LOCAL_TOKEN_PRICES: Readonly<Record<string, GenaiProvider>> = {
  google: {
    id: "google",
    name: "Google",
    api_pattern: "",
    models: [
      {
        // Gemini 4 Hydrogen, paid tier: $1.50 input and $7.50 output (thinking
        // included) per 1M tokens, flat across the context window. Cached
        // input $0.075 per 1M (the 95% implicit-cache discount).
        // Source: https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-4-hydrogen/
        // and https://ai.google.dev/gemini-api/docs/pricing
        id: "gemini-4-hydrogen",
        name: "Gemini 4 Hydrogen",
        match: {
          or: [
            { equals: "gemini-4-hydrogen" },
            { starts_with: "gemini-4-hydrogen-" }
          ]
        },
        prices: {
          input_mtok: 1.5,
          cache_read_mtok: 0.075,
          output_mtok: 7.5
        }
      },
      {
        id: "gemini-4-neon",
        name: "Gemini 4 Neon",
        match: {
          or: [
            { equals: "gemini-4-neon" },
            { starts_with: "gemini-4-neon-" }
          ]
        },
        prices: {
          input_mtok: 1.5,
          cache_read_mtok: 0.075,
          output_mtok: 7.5
        }
      }
    ]
  }
};

/**
 * Token/embedding cost in USD via genai-prices. Returns `null` when no price is
 * known (so the caller can fall back or report zero), and `0` for local models.
 */
function calcTokenPriceUsd(
  modelId: string,
  usage: UsageInfo,
  provider: ProviderId
): number | null {
  // This in-process fixture emits fixed tool calls and never contacts a service.
  if (provider === PROVIDER_IDS.FAKE && modelId === FAKE_APP_GREETING_MODEL) {
    return 0;
  }
  const providerLower = provider.toLowerCase();
  if (LOCAL_FREE_PROVIDERS.has(providerLower)) return 0;

  const gpUsage: Usage = {
    input_tokens: usage.inputTokens ?? 0,
    output_tokens: usage.outputTokens ?? 0
  };
  // genai-prices prices a 0/undefined cache count identically to an absent one,
  // so these guards only avoid passing redundant fields — toggling them is
  // behaviour-preserving. The discount/premium themselves are pinned by the
  // cache-read and cache-write tests, so we suppress the equivalent mutants.
  // Stryker disable all
  if (usage.cachedTokens && usage.cachedTokens > 0) {
    gpUsage.cache_read_tokens = usage.cachedTokens;
  }
  if (usage.cacheWriteTokens && usage.cacheWriteTokens > 0) {
    gpUsage.cache_write_tokens = usage.cacheWriteTokens;
  }
  // Stryker restore all

  const providerId = GENAI_PROVIDER_MAP[providerLower];
  // calcPrice throws on inconsistent counts (e.g. a gateway reporting the
  // uncached prompt portion in input_tokens while cache_read_tokens exceeds
  // it). Cost accounting must never abort a generation that already happened,
  // so treat a throw as "no price known".
  try {
    const result = calcPrice(
      gpUsage,
      modelId,
      providerId ? { providerId } : undefined
    );
    if (result) return result.total_price;
    const local = providerId ? LOCAL_TOKEN_PRICES[providerId] : undefined;
    if (!local) return null;
    const localResult = calcPrice(gpUsage, modelId, { provider: local });
    return localResult ? localResult.total_price : null;
  } catch (error) {
    // Stryker disable next-line StringLiteral: warning text is for humans, not asserted.
    log.warn(
      `Cost calculation failed for model ${modelId} (provider: ${provider})`,
      { error: error instanceof Error ? error.message : String(error) }
    );
    return null;
  }
}

/**
 * gpt-image-1 pricing tier for a given quality, or `null` when the model isn't
 * a per-image gpt-image model / no image count was reported.
 */
function gptImageQualityTier(
  modelId: string,
  usage: UsageInfo
): PricingTier | null {
  if (usage.imageCount === undefined) return null;
  const lower = modelId.toLowerCase();
  if (!/^gpt-image-1(?:$|-)/.test(lower)) return null;
  const qualityMap: Record<string, string> = {
    low: "imageGptLow",
    medium: "imageGptMedium",
    high: "imageGptHigh"
  };
  const tierName =
    qualityMap[(usage.imageQuality ?? "medium").toLowerCase()] ??
    "imageGptMedium";
  return PRICING_TIERS[tierName] ?? null;
}

/**
 * GPT Image 2.5 and 2.6 token pricing in USD.
 * Source: https://developers.openai.com/api/docs/pricing
 * Models: https://developers.openai.com/api/docs/models/gpt-image-2.6-flare
 * https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst
 */
function gptImageTokenCost(
  modelId: string,
  usage: UsageInfo
): number | null {
  if (
    !/^gpt-image-2\.[56]-(?:flare|sunburst)(?:-\d{4}-\d{2}-\d{2})?$/.test(
      modelId.toLowerCase()
    )
  ) {
    return null;
  }

  const inputTextTokens = usage.inputTextTokens ?? 0;
  const inputImageTokens = usage.inputImageTokens ?? 0;
  const unattributedInputTokens = Math.max(
    0,
    (usage.inputTokens ?? 0) - inputTextTokens - inputImageTokens
  );
  const outputImageTokens = usage.outputImageTokens ?? usage.outputTokens ?? 0;

  return (
    (inputTextTokens * 5 +
      (inputImageTokens + unattributedInputTokens) * 8 +
      outputImageTokens * 30) /
    1_000_000
  );
}

export class CostCalculator {
  /**
   * Get the local (non-token) pricing tier for a model, scoped by provider.
   * Token/embedding models are priced via genai-prices and return `null` here.
   */
  static getTier(modelId: string, provider: ProviderId): string | null {
    const modelLower = modelId.toLowerCase();
    const providerLower = provider.toLowerCase();

    // Fast path. The longest-prefix scan below returns the identical tier for an
    // exact id (a key is always a prefix of itself, and ties to the longest
    // candidate), so mutating this block away is a perf change, not a behaviour
    // change — hence equivalent mutants we suppress rather than chase.
    // Stryker disable all
    const providerKey = `${providerLower}:${modelLower}`;
    if (providerKey in MODEL_TO_TIER) {
      return MODEL_TO_TIER[providerKey];
    }
    // Stryker restore all

    // Longest-prefix match within the same provider.
    const providerPrefix = `${providerLower}:`;
    // All filtered keys share the same-length providerPrefix, so sorting by raw
    // key length is identical to sorting by model-part length (longest first).
    const providerKeys = Object.keys(MODEL_TO_TIER)
      .filter((key) => key.startsWith(providerPrefix))
      .sort((a, b) => b.length - a.length);
    for (const key of providerKeys) {
      const modelPart = key.substring(providerPrefix.length);
      if (modelLower.startsWith(modelPart)) {
        return MODEL_TO_TIER[key];
      }
    }

    return null;
  }

  /**
   * Calculate the cost of an API call in USD.
   *
   * @param modelId - The model identifier
   * @param usage - Usage information from the API response
   * @param provider - Provider name for pricing lookup
   * @returns Cost in US dollars (0 when no price is known)
   */
  static calculate(
    modelId: string,
    usage: UsageInfo,
    provider: ProviderId
  ): number {
    // gpt-image-1 is priced per image by quality, which no MODEL_TO_TIER entry
    // can express — resolve it before the generic tier lookup.
    const gptImageTier = gptImageQualityTier(modelId, usage);
    if (gptImageTier) {
      return CostCalculator._calculateForTier(gptImageTier, usage);
    }

    const gptImageCost = gptImageTokenCost(modelId, usage);
    if (gptImageCost !== null) return gptImageCost;

    // Non-token modalities (image / audio duration / characters / 3D task).
    const tierName = CostCalculator.getTier(modelId, provider);
    // Stryker disable next-line ConditionalExpression: forcing this true is equivalent — PRICING_TIERS[null] is undefined, so it falls through to token pricing with only a redundant warn.
    if (tierName !== null) {
      const tier = PRICING_TIERS[tierName];
      if (tier !== undefined) {
        return CostCalculator._calculateForTier(tier, usage);
      }
      // Stryker disable next-line StringLiteral: warning text is for humans, not asserted.
      log.warn(`Pricing tier '${tierName}' not defined`);
    }

    // Token / embedding pricing via @pydantic/genai-prices (real USD).
    const tokenCost = calcTokenPriceUsd(modelId, usage, provider);
    if (tokenCost !== null) return tokenCost;

    // Stryker disable next-line StringLiteral: warning text is for humans, not asserted.
    log.warn(`No price found for model: ${modelId} (provider: ${provider})`);
    return 0.0;
  }

  /**
   * Token cost in USD, or `null` when no price is known for the model.
   *
   * {@link calculate} answers 0 for an unpriced model because accounting must
   * never break a generation that already ran. A budget decides whether a call
   * happens *at all*, and there "unknown" must not read as "free" — so the
   * missing-price case is a distinct answer here, and callers that reserve
   * against a cap fail closed on it.
   */
  static estimateTokenCostUsd(
    modelId: string,
    usage: UsageInfo,
    provider: ProviderId
  ): number | null {
    return calcTokenPriceUsd(modelId, usage, provider);
  }

  /** Cost for a local non-token modality tier, in USD. */
  private static _calculateForTier(
    tier: PricingTier,
    usage: UsageInfo
  ): number {
    const inputCharacters = usage.inputCharacters ?? 0;
    const durationSeconds = usage.durationSeconds ?? 0;
    const imageCount = usage.imageCount ?? 0;
    const videoSeconds = usage.videoSeconds ?? 0;

    switch (tier.costType) {
      case CostType.CHARACTER_BASED:
        return (inputCharacters / 1000) * (tier.per1kChars ?? 0);
      case CostType.DURATION_BASED:
        return (durationSeconds / 60.0) * (tier.perMinute ?? 0);
      case CostType.IMAGE_BASED:
        return imageCount * (tier.perImage ?? 0);
      case CostType.VIDEO_BASED:
        return videoSeconds * (tier.perSecondVideo ?? 0);
      case CostType.TASK_BASED:
        return (usage.taskCount ?? 1) * (tier.perTask ?? 0);
      default:
        return 0.0;
    }
  }
}

/** Calculate chat completion cost in USD. */
export function calculateChatCost(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
  cachedTokens: number = 0,
  provider: ProviderId = PROVIDER_IDS.OPENAI
): number {
  const usage: UsageInfo = { inputTokens, outputTokens, cachedTokens };
  return CostCalculator.calculate(modelId, usage, provider);
}

/** Calculate embedding cost in USD. */
export function calculateEmbeddingCost(
  modelId: string,
  inputTokens: number,
  provider: ProviderId = PROVIDER_IDS.OPENAI
): number {
  const usage: UsageInfo = { inputTokens };
  return CostCalculator.calculate(modelId, usage, provider);
}

/** Calculate TTS cost in USD. */
export function calculateSpeechCost(
  modelId: string,
  inputChars: number,
  provider: ProviderId = PROVIDER_IDS.OPENAI
): number {
  const usage: UsageInfo = { inputCharacters: inputChars };
  return CostCalculator.calculate(modelId, usage, provider);
}

/** Calculate ASR/Whisper cost in USD. */
export function calculateWhisperCost(
  modelId: string,
  durationSeconds: number,
  provider: ProviderId = PROVIDER_IDS.OPENAI
): number {
  const usage: UsageInfo = { durationSeconds };
  return CostCalculator.calculate(modelId, usage, provider);
}

/**
 * Calculate 3D model generation cost in USD.
 * Pass `taskCount` > 1 only if multiple tasks were submitted (rare).
 */
export function calculateModel3DCost(
  modelId: string,
  provider: ProviderId,
  taskCount: number = 1
): number {
  const usage: UsageInfo = { taskCount };
  return CostCalculator.calculate(modelId, usage, provider);
}

/** Calculate image generation cost in USD. */
export function calculateImageCost(
  modelId: string,
  imageCount: number = 1,
  // Stryker disable next-line StringLiteral: default "medium" and "" both resolve to imageGptMedium via the ?? fallback below.
  quality: string = "medium",
  provider: ProviderId = PROVIDER_IDS.OPENAI
): number {
  const usage: UsageInfo = { imageCount, imageQuality: quality };
  return CostCalculator.calculate(modelId, usage, provider);
}
