/**
 * The `generations` capability module — the record of every media
 * generation, readable by the agent that asked for it.
 *
 * A generation capability (`generate_image`, `render_storyboard_clips`, …)
 * returns a `generation_id`. Five capabilities read that row, wait for it to
 * settle when the call was started in the background, stop it, and ask the
 * provider what it billed. Every read is scoped to the caller: `findForUser`
 * and `listGenerations` carry the user id in the WHERE, so an id belonging to
 * someone else reads as absent.
 *
 * Two more read the *provider's* own record through
 * `BaseProvider.listGenerations` / `getGeneration` — generations this
 * installation never ran, and the price the provider billed rather than the
 * estimate. Those are the provider's rows, scoped by the account the API key
 * belongs to, not by NodeTool's user id.
 *
 * Design: docs/media-generation-tracking-design.md § 10.
 */

import { deriveGenerationStatus } from "@nodetool-ai/protocol";
import {
  generationRegistry,
  generationDeliveryOf,
  type GenerationDelivery,
  isProviderGenerationsUnsupported,
  type BaseProvider,
  type ProcessingContextModelInterfaces,
  type ProviderGenerationQuery,
  type ProviderGenerationStatus
} from "@nodetool-ai/runtime";
import type {
  CapabilityExport,
  CapabilityModule,
  CapabilityRun
} from "./types.js";
import { resolveCapabilityMethod } from "./store-port.js";
import { userIdOf } from "../tools/mcp-tool-support.js";
import {
  listGenerationsSpec,
  getGenerationSpec,
  awaitGenerationSpec,
  cancelGenerationSpec,
  reconcileGenerationSpec,
  listProviderGenerationsSpec,
  getProviderGenerationSpec
} from "./generations.specs.js";
import { isNonEmptyString, isRecord, isString } from "../utils/type-guards.js";
import { cancelGenerationForUser } from "../generation-cancel.js";

const DEFAULT_AWAIT_SECONDS = 300;
const MAX_AWAIT_SECONDS = 1800;
/** How often a cross-process wait re-reads the row. */
const AWAIT_POLL_MS = 5_000;

/** The shape every capability here returns for one generation. */
export interface GenerationRecord {
  delivery?: GenerationDelivery;
  generation_id: string;
  status: string;
  submission_status: string | null;
  provider_status: string | null;
  output_status: string | null;
  attachment_status: string | null;
  provider: string;
  model: string;
  capability: string | null;
  cost: number | null;
  currency: string | null;
  billing_unit: string | null;
  quantity: number | null;
  unit_price: number | null;
  price_source: string | null;
  asset_ids: string[];
  asset_uris: string[];
  started_at: string | null;
  completed_at: string | null;
  duration_seconds: number | null;
  /** The generation's own failure, if any. Not a tool failure. */
  generation_error: string | null;
  submission_error: string | null;
  provider_error: string | null;
  output_error: string | null;
  attachment_error: string | null;
  origin: {
    surface: string | null;
    thread_id: string | null;
    tool_call_id: string | null;
    job_id: string | null;
    node_id: string;
    workflow_id: string | null;
  };
  provider_request_id: string | null;
  reconcile: {
    reconciled_at: string | null;
    attempts: number;
    error: string | null;
    next_at: string | null;
  };
}

const PUBLIC_STATUSES = new Set([
  "pending",
  "running",
  "recovering",
  "completed",
  "failed",
  "cancelled",
  "needs_attention",
  "interrupted"
]);

function lifecycleError(
  metadata: Record<string, unknown> | null,
  key: string
): string | null {
  return metaString(metadata, key);
}

/** Derive the public state without treating a provider success as saved output. */
export function publicGenerationStatus(
  row: Parameters<typeof deriveGenerationStatus>[0] & {
    status: string;
    lifecycle_owner?: string | null;
  }
): string {
  if (row.status === "interrupted") return "interrupted";
  if (row.lifecycle_owner !== "durable") {
    return PUBLIC_STATUSES.has(row.status) ? row.status : "pending";
  }
  return deriveGenerationStatus(row);
}

function metaString(
  metadata: Record<string, unknown> | null,
  key: string
): string | null {
  const value = metadata?.[key];
  return isString(value) ? value : null;
}

type StoreGenerationRow = NonNullable<
  Awaited<
    ReturnType<NonNullable<ProcessingContextModelInterfaces["getGeneration"]>>
  >
>;

export function generationRecord(
  row: StoreGenerationRow
): GenerationRecord {
  const delivery = generationDeliveryOf(row.metadata?.delivery);
  const assetIds = Array.isArray(row.asset_ids)
    ? row.asset_ids.filter(isString)
    : [];
  const record: GenerationRecord = {
    generation_id: row.id,
    status: publicGenerationStatus(row),
    submission_status: row.submission_status ?? null,
    provider_status: row.provider_status ?? null,
    output_status: row.output_status ?? null,
    attachment_status: row.attachment_status ?? null,
    provider: row.provider,
    model: row.model,
    capability: row.capability ?? null,
    cost: row.cost ?? null,
    currency: row.currency ?? null,
    billing_unit: row.billing_unit ?? null,
    quantity: row.quantity ?? null,
    unit_price: row.unit_price ?? null,
    price_source: metaString(row.metadata, "price_source"),
    asset_ids: assetIds,
    asset_uris: assetIds.map((id) => `asset://${id}`),
    started_at: row.started_at ?? null,
    completed_at: row.completed_at,
    duration_seconds: row.duration ?? null,
    generation_error: row.error,
    submission_error: lifecycleError(row.metadata, "submission_error"),
    provider_error: lifecycleError(row.metadata, "provider_error"),
    output_error: lifecycleError(row.metadata, "output_error"),
    attachment_error: lifecycleError(row.metadata, "attachment_error"),
    origin: {
      surface: row.surface ?? null,
      thread_id: row.thread_id ?? null,
      tool_call_id: row.tool_call_id ?? null,
      job_id: row.job_id ?? null,
      node_id: row.node_id,
      workflow_id: row.workflow_id
    },
    provider_request_id: row.provider_request_id,
    reconcile: {
      reconciled_at: row.reconciled_at ?? null,
      attempts: row.reconcile_attempts ?? 0,
      error: metaString(row.metadata, "reconcile_error"),
      next_at: metaString(row.metadata, "reconcile_next_at")
    }
  };
  if (delivery) {
    record.delivery = delivery;
  }
  return record;
}

function optionalString(value: unknown): string | undefined {
  return isNonEmptyString(value) ? value : undefined;
}

function bounded(value: unknown, fallback: number, max: number): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, max);
}

async function findGenerationRow(
  run: CapabilityRun,
  userId: string,
  id: string,
  includeParameters = false
): Promise<
  | { ok: true; row: StoreGenerationRow | null }
  | { ok: false; error: string }
> {
  const getGenerationFn = await resolveCapabilityMethod(run, "getGeneration");
  if (!getGenerationFn) {
    return {
      ok: false,
      error: "Store does not implement 'getGeneration' for this capability."
    };
  }
  return {
    ok: true,
    row: await getGenerationFn({ userId, id, includeParameters })
  };
}

const listGenerations: CapabilityExport = {
  spec: listGenerationsSpec,
  impl: async (run, params) => {
    const userId = userIdOf(run.context);
    const status = optionalString(params["status"]);
    const provider = optionalString(params["provider"]);
    const capability = optionalString(params["capability"]);
    const threadId = optionalString(params["thread_id"]);
    const jobId = optionalString(params["job_id"]);
    const since = optionalString(params["since"]);
    const limit = bounded(params["limit"], 50, 500);
    const startKey = optionalString(params["start_key"]);

    const listGenerationsFn = await resolveCapabilityMethod(
      run,
      "listGenerations"
    );
    if (listGenerationsFn) {
      const result = await listGenerationsFn({
        userId,
        ...(status !== undefined && { status }),
        ...(provider !== undefined && { provider }),
        ...(capability !== undefined && { capability }),
        ...(threadId !== undefined && { threadId }),
        ...(jobId !== undefined && { jobId }),
        ...(since !== undefined && { since }),
        limit,
        ...(startKey !== undefined && { cursor: startKey })
      });
      return {
        generations: result.generations.map(generationRecord),
        next: result.next
      };
    }
    const hasOtherFilters = Boolean(
      status || provider || capability || jobId || since || startKey
    );
    const listThreadGenerationsFn = await resolveCapabilityMethod(
      run,
      "listThreadGenerations"
    );
    if (threadId && !hasOtherFilters && listThreadGenerationsFn) {
      const { generations } = await listThreadGenerationsFn({
        userId,
        threadId,
        limit
      });
      return { generations, next: null };
    }
    return {
      error: "list_generations is not available on this store."
    };
  }
};

const getGeneration: CapabilityExport = {
  spec: getGenerationSpec,
  impl: async (run, params) => {
    const id = String(params["generation_id"] ?? "");
    const found = await findGenerationRow(run, userIdOf(run.context), id, true);
    if (!found.ok) return { error: found.error };
    const row = found.row;
    if (!row) return { error: `Generation ${id} was not found.` };
    return {
      ...generationRecord(row),
      parameters: isRecord(row.parameters) ? row.parameters : null,
      metadata: isRecord(row.metadata) ? row.metadata : null
    };
  }
};

const TERMINAL = new Set([
  "completed",
  "failed",
  "cancelled",
  "needs_attention",
  "interrupted"
]);

const awaitGeneration: CapabilityExport = {
  spec: awaitGenerationSpec,
  impl: async (run, params) => {
    const userId = userIdOf(run.context);
    const id = String(params["generation_id"] ?? "");
    const timeoutMs =
      bounded(
        params["timeout_seconds"],
        DEFAULT_AWAIT_SECONDS,
        MAX_AWAIT_SECONDS
      ) * 1000;
    const startedAt = Date.now();
    const initial = await findGenerationRow(run, userId, id);
    if (!initial.ok) return { error: initial.error };
    let row = initial.row;
    if (!row && generationRegistry.isRunning(id)) {
      // A background generation registers in `generationRegistry` synchronously
      // while its start row lands asynchronously through the cost-ledger
      // listener. Give that initial insert a brief window to land before
      // declaring the id missing.
      const appearDeadline = Math.min(Date.now() + 500, startedAt + timeoutMs);
      while (!row && Date.now() < appearDeadline) {
        const waitMs = Math.min(25, appearDeadline - Date.now());
        if (waitMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, waitMs));
        }
        const retry = await findGenerationRow(run, userId, id);
        if (!retry.ok) return { error: retry.error };
        row = retry.row;
      }
    }
    if (!row) return { error: `Generation ${id} was not found.` };
    if (TERMINAL.has(publicGenerationStatus(row))) return generationRecord(row);

    // In this process the registry settles the moment the call returns; the
    // tracker's row write follows within the same tick, so one re-read after
    // the settle is enough. In another process, only the row can answer.
    const deadline = startedAt + timeoutMs;
    while (Date.now() < deadline) {
      const slice = Math.min(AWAIT_POLL_MS, deadline - Date.now());
      const outcome = generationRegistry.isRunning(id)
        ? await generationRegistry.wait(id, slice)
        : await new Promise<null>((resolve) =>
            setTimeout(() => resolve(null), slice)
          );
      if (outcome) {
        // Give the tracker's write a moment to land, then read the row.
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const next = await findGenerationRow(run, userId, id);
      if (!next.ok) return { error: next.error };
      row = next.row;
      if (!row) return { error: `Generation ${id} was not found.` };
      if (TERMINAL.has(publicGenerationStatus(row)))
        return generationRecord(row);
      if (run.signal?.aborted || run.context.signal?.aborted) break;
    }
    return {
      ...generationRecord(row),
      waited_seconds: Math.round((Date.now() - startedAt) / 1000)
    };
  }
};

const cancelGeneration: CapabilityExport = {
  spec: cancelGenerationSpec,
  impl: async (run, params) => {
    const userId = userIdOf(run.context);
    const id = String(params["generation_id"] ?? "");
    if (run.store !== undefined && !run.store.getGeneration) {
      return {
        generation_id: id,
        cancelled: false,
        error: "Store does not implement 'getGeneration' for this capability."
      };
    }
    const outcome = await cancelGenerationForUser(id, userId, run.store);
    if (outcome.status === "cancellation_requested") {
      return {
        generation_id: id,
        status: publicGenerationStatus(outcome.row),
        cancelled: false,
        cancellation_requested: true,
        note: "Cancellation was requested; the durable worker will close the record after the provider responds."
      };
    }
    if (outcome.status === "not_running") {
      return {
        generation_id: id,
        cancelled: false,
        ...(outcome.durable && { cancellation_requested: false }),
        error: `Generation ${id} is not running — it already settled, or it is not yours.`
      };
    }
    const aborted = outcome.status === "aborted";
    return {
      generation_id: id,
      status: "cancelled",
      aborted,
      note: aborted
        ? undefined
        : "The record is closed; the provider call runs in another process and finishes on its own."
    };
  }
};

const reconcileGenerationCapability: CapabilityExport = {
  spec: reconcileGenerationSpec,
  impl: async (run, params) => {
    if (run.store !== undefined) {
      return {
        error: "reconcile_generation is not available on this store."
      };
    }
    const { reconcileGeneration } = await import("@nodetool-ai/execution");
    const id = String(params["generation_id"] ?? "");
    const outcome = await reconcileGeneration(
      id,
      userIdOf(run.context),
      (key) => run.context.getSecret(key)
    );
    if (!outcome.found) return { error: `Generation ${id} was not found.` };
    return {
      generation_id: id,
      before: outcome.before,
      after: outcome.after,
      reconciled: outcome.reconciled,
      reason: outcome.reason ?? null
    };
  }
};

const PROVIDER_STATUSES: ReadonlySet<string> = new Set([
  "running",
  "completed",
  "failed",
  "cancelled",
  "unknown"
]);

function providerStatus(value: unknown): ProviderGenerationStatus | undefined {
  if (!isString(value) || !PROVIDER_STATUSES.has(value)) return undefined;
  // SAFETY: the set holds exactly the members of ProviderGenerationStatus,
  // and `has` just proved this string is one of them.
  return value as ProviderGenerationStatus;
}

/**
 * The provider instance, or the reason there isn't one. A missing key and an
 * unregistered id both arrive here as a throw, and the agent needs to read
 * which it was rather than see the tool fail.
 */
async function providerOf(
  run: CapabilityRun,
  providerId: string
): Promise<BaseProvider | string> {
  try {
    return await run.context.getProvider(providerId);
  } catch (err) {
    return `Provider '${providerId}' is not available: ${
      err instanceof Error ? err.message : String(err)
    }`;
  }
}

const listProviderGenerations: CapabilityExport = {
  spec: listProviderGenerationsSpec,
  impl: async (run, params) => {
    const providerId = String(params["provider"] ?? "");
    const provider = await providerOf(run, providerId);
    if (isString(provider)) return { error: provider };

    const query: ProviderGenerationQuery = {
      limit: bounded(params["limit"], 50, 100)
    };
    const model = optionalString(params["model"]);
    if (model) query.model = model.split(",").map((id) => id.trim());
    const status = providerStatus(params["status"]);
    if (status) query.status = status;
    const since = optionalString(params["since"]);
    if (since) query.since = since;
    const until = optionalString(params["until"]);
    if (until) query.until = until;
    const cursor = optionalString(params["cursor"]);
    if (cursor) query.cursor = cursor;
    if (run.context.signal) query.signal = run.context.signal;

    try {
      const page = await provider.listGenerations(query);
      return {
        provider: providerId,
        generations: page.generations,
        next_cursor: page.next_cursor,
        note: page.note
      };
    } catch (err) {
      if (isProviderGenerationsUnsupported(err)) {
        return {
          provider: providerId,
          error:
            `${providerId} keeps no listable generation history. Read this ` +
            `installation's own record with list_generations.`
        };
      }
      throw err;
    }
  }
};

const getProviderGeneration: CapabilityExport = {
  spec: getProviderGenerationSpec,
  impl: async (run, params) => {
    const providerId = String(params["provider"] ?? "");
    const requestId = String(params["request_id"] ?? "");
    const provider = await providerOf(run, providerId);
    if (isString(provider)) return { error: provider };

    const lookup: { model?: string; signal?: AbortSignal } = {};
    const model = optionalString(params["model"]);
    if (model) lookup.model = model;
    if (run.context.signal) lookup.signal = run.context.signal;

    try {
      const row = await provider.getGeneration(requestId, lookup);
      if (!row) {
        return {
          provider: providerId,
          request_id: requestId,
          error: `${providerId} has no request ${requestId}.`
        };
      }
      return row;
    } catch (err) {
      if (isProviderGenerationsUnsupported(err)) {
        return {
          provider: providerId,
          error:
            `${providerId} cannot be asked about a single generation. Read ` +
            `this installation's own record with get_generation.`
        };
      }
      throw err;
    }
  }
};

export const GENERATION_CAPABILITIES: readonly CapabilityExport[] = [
  listGenerations,
  getGeneration,
  awaitGeneration,
  cancelGeneration,
  reconcileGenerationCapability,
  listProviderGenerations,
  getProviderGeneration
];

export const module: CapabilityModule = {
  module: "generations",
  exports: GENERATION_CAPABILITIES
};

export {
  listGenerations,
  getGeneration,
  awaitGeneration,
  cancelGeneration,
  reconcileGenerationCapability as reconcileGeneration,
  listProviderGenerations,
  getProviderGeneration
};
