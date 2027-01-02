import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { Prediction, deriveGenerationStatus } from "@nodetool-ai/models";
import { cancelGenerationForUser } from "@nodetool-ai/agents";
import { getModelUnitPrice } from "@nodetool-ai/model-pricing";
import genspendPricingCatalog, { GENSPEND_CURRENCY } from "@nodetool-ai/model-pricing/genspend-catalog";
import falUnitPricingCatalog from "@nodetool-ai/model-pricing/fal-unit-pricing-catalog";
import kieUnitPricingCatalog from "@nodetool-ai/model-pricing/kie-unit-pricing-catalog";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";

const generationRecord = z.object({
  generation_id: z.string(),
  project_id: z.string().nullable(),
  /** The thread the generation belongs to: a chat turn or a Create session. */
  thread_id: z.string().nullable(),
  /** The `generate_media` request id the client correlates on. */
  request_id: z.string().nullable(),
  /** The workflow run that made it, when a workflow node made it. */
  workflow_id: z.string().nullable(),
  job_id: z.string().nullable(),
  status: z.string(),
  provider: z.string(),
  model: z.string(),
  capability: z.string().nullable(),
  /** The prompt as the provider received it, when the request had one. */
  prompt: z.string().nullable(),
  /** Assets the generation produced. */
  asset_ids: z.array(z.string()),
  cost: z.number().nullable(),
  currency: z.string().nullable(),
  billing_unit: z.string().nullable(),
  quantity: z.number().nullable(),
  unit_price: z.number().nullable(),
  price_source: z.string().nullable(),
  started_at: z.string().nullable(),
  completed_at: z.string().nullable(),
  generation_error: z.string().nullable(),
  submission_error: z.string().nullable(),
  provider_error: z.string().nullable(),
  output_error: z.string().nullable(),
  attachment_error: z.string().nullable(),
  submission_status: z.string().nullable(),
  provider_status: z.string().nullable(),
  output_status: z.string().nullable(),
  attachment_status: z.string().nullable(),
  cancellation_requested: z.boolean(),
  can_cancel: z.boolean()
});

function toRecord(row: Prediction): z.infer<typeof generationRecord> {
  const source = row.metadata?.price_source;
  const errorField = (key: string): string | null => {
    const value = row.metadata?.[key];
    return typeof value === "string" ? value : null;
  };
  return {
    generation_id: row.id,
    project_id: row.project_id,
    thread_id: row.thread_id,
    request_id: row.request_id,
    workflow_id: row.workflow_id,
    job_id: row.job_id,
    status: row.status === "interrupted" ? "interrupted" :
      row.lifecycle_owner === "durable" ? deriveGenerationStatus(row) : row.status,
    provider: row.provider,
    model: row.model,
    capability: row.capability,
    prompt: typeof row.parameters?.prompt === "string" ? row.parameters.prompt : null,
    asset_ids: row.asset_ids ?? [],
    cost: row.cost,
    currency: row.currency,
    billing_unit: row.billing_unit,
    quantity: row.quantity,
    unit_price: row.unit_price,
    price_source: typeof source === "string" ? source : null,
    started_at: row.started_at,
    completed_at: row.completed_at,
    generation_error: row.error,
    submission_error: errorField("submission_error"),
    provider_error: errorField("provider_error"),
    output_error: errorField("output_error"),
    attachment_error: errorField("attachment_error"),
    submission_status: row.submission_status,
    provider_status: row.provider_status,
    output_status: row.output_status,
    attachment_status: row.attachment_status,
    cancellation_requested: row.cancel_requested_at !== null,
    can_cancel: row.cancel_requested_at === null && (row.lifecycle_owner === "durable"
      ? ["pending", "accepted", "submitting", "submitted", "submission_unknown", "recovering", "running"].includes(row.status)
      : row.status === "running")
  };
}

async function requireGeneration(userId: string, id: string, projectId?: string): Promise<Prediction> {
  const resolved = await Prediction.resolveForUser(userId, id, projectId);
  if (resolved.ambiguous) {
    throw new TRPCError({ code: "CONFLICT", message: "Generation ID is ambiguous. Use the full ID." });
  }
  if (!resolved.row) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Generation not found" });
  }
  return resolved.row;
}

export const generationsRouter = router({
  get: protectedProcedure
    .input(z.object({ id: z.string().min(1), project_id: z.string().min(1).optional() }))
    .output(generationRecord)
    .query(async ({ ctx, input }) => {
      const row = await requireGeneration(ctx.userId, input.id, input.project_id);
      return toRecord(row);
    }),
  list: protectedProcedure
    .input(z.object({
      project_id: z.string().min(1).optional(),
      thread_id: z.string().min(1).optional(),
      limit: z.number().int().min(1).max(500).default(100),
      start_key: z.string().min(1).max(1024).optional()
    }))
    .output(z.object({ generations: z.array(generationRecord), next: z.string().nullable() }))
    .query(async ({ ctx, input }) => {
      try {
        const [rows, next] = await Prediction.listGenerations(ctx.userId, {
          projectId: input.project_id,
          threadId: input.thread_id,
          limit: input.limit,
          startKey: input.start_key
        });
        return { generations: rows.map(toRecord), next: next || null };
      } catch (error) {
        if (error instanceof RangeError) {
          throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        }
        throw error;
      }
    }),
  cancel: protectedProcedure
    .input(z.object({ id: z.string().min(1), project_id: z.string().min(1).optional() }))
    .output(z.object({
      id: z.string(),
      outcome: z.enum(["aborted", "closed", "cancellation_requested", "not_running"])
    }))
    .mutation(async ({ ctx, input }) => {
      const row = await requireGeneration(ctx.userId, input.id, input.project_id);
      const outcome = await cancelGenerationForUser(row.id, ctx.userId);
      return { id: row.id, outcome: outcome.status };
    }),
  estimateCost: protectedProcedure
    .input(z.object({
      provider: z.string().min(1),
      model: z.string().min(1),
      kind: z.string().optional(),
      count: z.number().positive().optional(),
      quantity: z.number().positive().optional(),
      durationSec: z.number().positive().optional(),
      resolution: z.string().optional(),
      width: z.number().positive().optional(),
      height: z.number().positive().optional(),
      withAudio: z.boolean().optional(),
      tier: z.string().optional(),
      referenceImages: z.number().nonnegative().optional(),
      referenceVideoSeconds: z.number().nonnegative().optional(),
      megapixels: z.number().positive().optional(),
      characters: z.number().nonnegative().optional()
    }))
    .output(z.object({
      estimatedUsd: z.number().nullable(),
      unitPriceUsd: z.number().nullable(),
      billingUnit: z.string().nullable(),
      currency: z.string(),
      priceSource: z.string().nullable(),
      breakdown: z.string().nullable(),
      assumptions: z.array(z.string()),
      warnings: z.array(z.string()),
      declinedReason: z.string().nullable()
    }))
    .query(({ input }) => {
      const resolution =
        input.resolution ??
        (input.width && input.height ? `${input.width}x${input.height}` : undefined);
      const megapixels =
        input.megapixels ??
        (input.width && input.height ? (input.width * input.height) / 1_000_000 : undefined);
      const priced = getModelUnitPrice(
        { provider: input.provider, id: input.model },
        {
          resolution,
          seconds: input.durationSec,
          withAudio: input.withAudio,
          tier: input.tier,
          referenceImages: input.referenceImages,
          referenceVideoSeconds: input.referenceVideoSeconds,
          megapixels,
          characters: input.characters
        }
      );
      if (!priced) {
        return {
          estimatedUsd: null,
          unitPriceUsd: null,
          billingUnit: null,
          currency: GENSPEND_CURRENCY,
          priceSource: null,
          breakdown: null,
          assumptions: [],
          warnings: [],
          declinedReason: null
        };
      }
      if (priced.declined) {
        return {
          estimatedUsd: null,
          unitPriceUsd: null,
          billingUnit: priced.billing_unit || null,
          currency: priced.currency ?? GENSPEND_CURRENCY,
          priceSource: priced.source ?? null,
          breakdown: priced.breakdown ?? null,
          assumptions: priced.assumptions ?? [],
          warnings: priced.warnings ?? [],
          declinedReason: priced.declined
        };
      }
      const multiplier = input.count ?? input.quantity ?? 1;
      const unitPriceUsd = Number.isFinite(priced.unit_price) ? priced.unit_price : null;
      const estimatedUsd = unitPriceUsd !== null ? unitPriceUsd * multiplier : null;
      return {
        estimatedUsd,
        unitPriceUsd,
        billingUnit: priced.billing_unit || null,
        currency: priced.currency ?? GENSPEND_CURRENCY,
        priceSource: priced.source ?? null,
        breakdown: priced.breakdown ?? null,
        assumptions: priced.assumptions ?? [],
        warnings: priced.warnings ?? [],
        declinedReason: null
      };
    }),
  listModelPrices: protectedProcedure
    .input(z.object({
      providers: z.array(z.string().min(1)).optional()
    }).optional())
    .output(z.object({
      prices: z.array(z.object({
        provider: z.string(),
        model: z.string(),
        unitPriceUsd: z.number(),
        billingUnit: z.string().nullable(),
        currency: z.string(),
        priceSource: z.string().nullable()
      }))
    }))
    .query(({ input }) => {
      const providerFilter =
        input?.providers && input.providers.length > 0 ? new Set(input.providers) : null;
      const seen = new Set<string>();
      const prices: Array<{
        provider: string;
        model: string;
        unitPriceUsd: number;
        billingUnit: string | null;
        currency: string;
        priceSource: string | null;
      }> = [];

      const pushEntry = (
        provider: string,
        model: string,
        unitPriceUsd: unknown,
        billingUnit: unknown,
        currency: unknown
      ): void => {
        if (providerFilter && !providerFilter.has(provider)) return;
        if (typeof unitPriceUsd !== "number" || !Number.isFinite(unitPriceUsd)) return;
        const key = `${provider}::${model}`;
        if (seen.has(key)) return;
        seen.add(key);
        prices.push({
          provider,
          model,
          unitPriceUsd,
          billingUnit: typeof billingUnit === "string" && billingUnit.length > 0 ? billingUnit : null,
          currency: typeof currency === "string" && currency.length > 0 ? currency : GENSPEND_CURRENCY,
          priceSource: "bundle"
        });
      };

      for (const [key, entry] of Object.entries(genspendPricingCatalog.prices)) {
        const sep = key.indexOf(":");
        if (sep <= 0) continue;
        const provider = key.slice(0, sep);
        const model = key.slice(sep + 1);
        pushEntry(provider, model, entry.unit_price, entry.billing_unit, GENSPEND_CURRENCY);
      }

      if (!providerFilter || providerFilter.has(PROVIDER_IDS.FAL_AI)) {
        const falPrices = falUnitPricingCatalog.prices ?? {};
        for (const [model, entry] of Object.entries(falPrices)) {
          const row = entry as { unit_price?: unknown; billing_unit?: unknown; currency?: unknown };
          pushEntry(PROVIDER_IDS.FAL_AI, model, row.unit_price, row.billing_unit, row.currency);
        }
      }

      if (!providerFilter || providerFilter.has(PROVIDER_IDS.KIE)) {
        const kiePrices = kieUnitPricingCatalog.prices ?? {};
        for (const [model, entry] of Object.entries(kiePrices)) {
          const row = entry as { usd_price?: unknown; billing_unit?: unknown };
          pushEntry(PROVIDER_IDS.KIE, model, row.usd_price, row.billing_unit, GENSPEND_CURRENCY);
        }
      }

      return { prices };
    })
});
