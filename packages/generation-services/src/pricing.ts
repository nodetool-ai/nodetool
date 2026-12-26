/**
 * Prices a unit-billed generation against the model catalogs, the same
 * catalogs the editor's cost preview and the pre-run budget gate read.
 */

import { getModelUnitPrice } from "@nodetool-ai/model-pricing";
import { extractPricingParams } from "@nodetool-ai/node-sdk/pricing-params";

/**
 * Capabilities a provider bills per output rather than per token. Chat,
 * streaming chat and embeddings are absent on purpose: a token-billed call
 * reaches this ledger by a different road, so admitting it here would book it
 * twice. A chat turn writes the provider instance's running total through
 * `ChatTurn._logProviderCall`; a workflow node reports its own delta through
 * `meterProviderSpend` -> `setProviderCost` -> `recordNodeProviderCost`.
 */
const UNIT_BILLED_CAPABILITIES = new Set([
  "text_to_image",
  "image_to_image",
  "inpainting",
  "outpaint_image",
  "text_to_video",
  "image_to_video",
  "reference_to_video",
  "video_to_video",
  "upscale_video",
  "interpolate_video",
  "outpaint_video",
  "matte_video",
  "upscale_image",
  "remove_background",
  "relight_image",
  "segment_image",
  "vectorize_image",
  "svg_layering",
  "video_to_image",
  "layer_decomposition",
  "dense_perception",
  "lip_sync",
  "text_to_speech",
  "text_to_music",
  "text_to_sound",
  "music_cover",
  "music_extend",
  "music_inpaint",
  "stem_separation",
  "audio_to_audio",
  "video_to_audio",
  "automatic_speech_recognition",
  "text_to_3d",
  "image_to_3d",
  "render_model3d"
]);

/** Whether a capability is billed per unit of output (and so belongs here). */
export function isUnitBilledCapability(
  capability: string | null | undefined
): boolean {
  return capability != null && UNIT_BILLED_CAPABILITIES.has(capability);
}

/** One generation to price and record. */
export interface GenerationSpend {
  userId: string;
  provider: string;
  model: string;
  capability?: string | null;
  /** Outputs produced — the multiplier on the catalog's per-run price. */
  quantity?: number;
  /** What the job stated, in provider parameter spelling (`duration_seconds`, `resolution`, …). */
  params?: Record<string, unknown> | null;
  nodeId?: string;
  nodeType?: string;
  workflowId?: string | null;
  /** The project this run belongs to, when it has one. */
  projectId?: string | null;
  /** The project document this run is producing, when it names one. */
  documentId?: string | null;
  durationMs?: number | null;
}

/** What the catalog answered for a generation, or `null` when it knows no price. */
export interface PricedGeneration {
  cost: number;
  unit_price: number;
  quantity: number;
  billing_unit: string;
  currency: string;
  /** The catalog's own reasoning, e.g. "5 s × $0.205/s at 720p". */
  breakdown?: string;
  /** What the catalog filled in because the job did not state it. */
  assumptions?: string[];
}

/**
 * Price a generation against the model catalogs. Returns `null` when no catalog
 * carries the model, or when the catalog declines to extrapolate — a refusal is
 * an answer, and inventing a number would be worse than recording none.
 */
export function priceGeneration(
  spend: GenerationSpend
): PricedGeneration | null {
  const quantity = spend.quantity ?? 1;
  if (!Number.isFinite(quantity) || quantity <= 0) return null;

  const price = getModelUnitPrice(
    { id: spend.model, provider: spend.provider },
    extractPricingParams(spend.params)
  );
  if (!price || price.declined) return null;
  if (!Number.isFinite(price.unit_price)) return null;

  const unit = (price.billing_unit ?? "").toLowerCase();
  const perVideoMp =
    unit.includes("megapixel") && isVideoCapability(spend.capability)
      ? videoMegapixels(spend.params)
      : null;
  const billedQuantity =
    unit.includes("megapixel") && isVideoCapability(spend.capability)
      ? perVideoMp === null
        ? null
        : perVideoMp * quantity
      : quantity;
  // A per-megapixel video is billed on every frame. Without the frame size
  // and length the catalog cannot price it, and one megapixel is far too low.
  if (billedQuantity === null) return null;

  const priced: PricedGeneration = {
    cost: price.unit_price * billedQuantity,
    unit_price: price.unit_price,
    quantity: billedQuantity,
    billing_unit: price.billing_unit || (spend.capability ?? "run"),
    currency: price.currency || "USD"
  };
  if (price.breakdown) priced.breakdown = price.breakdown;
  if (price.assumptions?.length) priced.assumptions = price.assumptions;
  return priced;
}

const VIDEO_FRAME_TIERS = {
  "480p": [854, 480],
  "540p": [960, 540],
  "580p": [1024, 580],
  "720p": [1280, 720],
  "1080p": [1920, 1080]
} satisfies Record<string, readonly [number, number]>;
const DEFAULT_VIDEO_FPS = 25;

function isVideoCapability(capability: string | null | undefined): boolean {
  return capability != null && /video/i.test(capability);
}

function positive(value: unknown): number | undefined {
  const n = typeof value === "string" ? Number.parseFloat(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined;
}

function framePixels(params: Record<string, unknown>): number | undefined {
  const width = positive(params.width);
  const height = positive(params.height);
  if (width !== undefined && height !== undefined) return width * height;
  for (const key of ["resolution", "video_size", "size", "aspect_ratio"]) {
    const value = params[key];
    if (typeof value !== "string") continue;
    const pair = /^(\d+)\s*[x*×]\s*(\d+)$/i.exec(value.trim());
    if (pair) return Number(pair[1]) * Number(pair[2]);
    const tierName = value.trim().toLowerCase();
    if (tierName in VIDEO_FRAME_TIERS) {
      const [w, h] = VIDEO_FRAME_TIERS[tierName as keyof typeof VIDEO_FRAME_TIERS];
      return w * h;
    }
  }
  return undefined;
}

/**
 * Megapixels across every frame of a clip: width × height × frames / 1e6.
 * Returns `null` when the job does not state the frame size or the length.
 */
export function videoMegapixels(
  params: Record<string, unknown> | null | undefined
): number | null {
  if (!params) return null;
  const pixels = framePixels(params);
  if (pixels === undefined) return null;
  const fps =
    positive(params.fps) ?? positive(params.frames_per_second) ?? DEFAULT_VIDEO_FPS;
  const frames =
    positive(params.num_frames) ??
    (() => {
      const seconds =
        positive(params.duration_seconds) ??
        positive(params.duration) ??
        positive(params.seconds);
      return seconds === undefined ? undefined : Math.round(seconds * fps);
    })();
  if (frames === undefined) return null;
  return Math.round((pixels * frames) / 10_000) / 100;
}
