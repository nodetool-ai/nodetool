/**
 * The generation tracker: the follower that owns the ledger row of a
 * generation the durable lifecycle does not own, from `running` to its
 * terminal state.
 *
 * The `running` message opens the row (same id as the message), the terminal
 * message closes it with the cost, the assets and the provider's receipt. Two
 * jobs live here too: a reconcile queue that is a query on the rows (so it
 * survives a restart) and a sweep that closes the rows a dead process left
 * open. Every read and write goes through the store port.
 *
 * Design: docs/media-generation-tracking-design.md § 6.
 */

import { createLogger } from "@nodetool-ai/config";
import type {
  GenerationReceipt,
  Prediction as PredictionMessage
} from "@nodetool-ai/protocol";
import {
  getCostReconciler,
  generationDeliveryOf,
  type AppRunContext,
  type GenerationDelivery,
  type GenerationRecord,
  type GenerationRecordUpdate,
  type ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime/generation";
import {
  appRunGenerationMetadata,
  appRunIdOf,
  type GenerationAppRunHooks
} from "./app-runs.js";
import { isUnitBilledCapability, priceGeneration } from "./pricing.js";
import type { GenerationStore } from "./store.js";

const log = createLogger("nodetool.generation-services.tracker");

/** Reconcile attempts after which a row leaves the queue. */
export const MAX_RECONCILE_ATTEMPTS = 5;

/** What a ledger row records about how it was priced and reconciled. */
interface GenerationRowMetadata {
  delivery?: GenerationDelivery;
  capability?: string | null;
  app_run_finalized?: boolean;
  price_source?: "provider" | "model-catalog" | "provider-billing";
  price_breakdown?: string;
  price_assumptions?: string[];
  unpriced_reason?: string | null;
  reconcile?: "unavailable";
  reconcile_error?: string;
  reconcile_next_at?: string;
  interrupted_reason?: string;
}

/** The store methods the tracker and the ledger call. */
export type GenerationLedgerStore = Pick<
  GenerationStore,
  "getGeneration" | "createGenerationRecord" | "updateGenerationRecord"
>;

/** The store methods of the host-wide reconcile and sweep jobs. */
export type GenerationMaintenanceStore = GenerationLedgerStore &
  Required<
    Pick<
      ProcessingContextModelInterfaces,
      "listGenerationsToReconcile" | "listInterruptedGenerations"
    >
  >;

/** The options a run's ledger follower carries. */
export interface GenerationTrackerOptions {
  store: GenerationLedgerStore;
  userId: string;
  workflowId: string | null;
  projectId?: string | null;
  documentId?: string | null;
  nodeType?: (nodeId: string) => string;
  resolveSecret?: (key: string) => Promise<string | null | undefined>;
  appRunContext?: AppRunContext;
  appRuns?: GenerationAppRunHooks;
}

/** The row's stored metadata, typed as what this module writes into it. */
function rowMetadata(row: GenerationRecord): GenerationRowMetadata {
  return { ...(row.metadata ?? {}) } as GenerationRowMetadata;
}

/** Minutes between attempts; the index is the attempt just made. */
const RECONCILE_BACKOFF_MINUTES = [1, 5, 30, 120, 720];

const MAX_TRACKER_ENTRIES = 2_000;

function trackBoundedSet(set: Set<string>, value: string): void {
  set.add(value);
  while (set.size > MAX_TRACKER_ENTRIES) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

function trackBoundedMap(
  map: Map<string, string[]>,
  key: string,
  value: string[]
): void {
  map.set(key, value);
  while (map.size > MAX_TRACKER_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/**
 * Ids whose `running` insert failed on this host (no database, a closed
 * connection). The later update for the same id is skipped silently instead
 * of logged a second time.
 */
const unrecorded = new Set<string>();

/**
 * Generations opened for a node that have not been linked to an asset yet,
 * keyed `${jobId}::${nodeId}`. The websocket autosave asks for them when it
 * persists that node's `generation_complete` (design § 8, S3).
 */
const unlinkedByNode = new Map<string, string[]>();

/**
 * Node ids whose generation carried a provider-stated cost, per attach. A
 * `node_update.provider_cost` for that node would be the same charge twice.
 */
export interface GenerationTrackerState {
  readonly receiptCostNodes: Set<string>;
  /**
   * Catalog-priced seam rows by the node id their prediction named, waiting
   * for the node's own charge. A node that reports its charge after the seam
   * priced the call would otherwise book the same call twice.
   */
  readonly seamRows: Map<string, string>;
}

export function createTrackerState(): GenerationTrackerState {
  return { receiptCostNodes: new Set(), seamRows: new Map() };
}

function nodeKey(jobId: string | null | undefined, nodeId: string): string {
  return `${jobId ?? ""}::${nodeId}`;
}

function receiptCost(
  receipt: GenerationReceipt | null | undefined
): NonNullable<GenerationReceipt["cost"]> | null {
  const cost = receipt?.cost;
  if (!cost || !Number.isFinite(cost.amount)) return null;
  return cost;
}

async function findRow(
  store: GenerationLedgerStore,
  userId: string,
  id: string
): Promise<GenerationRecord | null> {
  return store.getGeneration({ userId, id }).catch(() => null);
}

async function updateRow(
  store: GenerationLedgerStore,
  row: GenerationRecord,
  set: GenerationRecordUpdate,
  expect?: { reconcile_attempts?: number; status?: string }
): Promise<GenerationRecord | null> {
  const written = await store.updateGenerationRecord({
    userId: row.user_id,
    id: row.id,
    set,
    ...(expect && { expect })
  });
  return written.ok ? written.row : null;
}

/**
 * Handle one `prediction` message. Unit-billed capabilities only: a chat
 * completion already reaches the ledger through the provider's token
 * accounting, and a second row per LLM call would double it.
 */
export async function trackPredictionMessage(
  msg: PredictionMessage,
  options: GenerationTrackerOptions,
  state: GenerationTrackerState
): Promise<void> {
  if (!isUnitBilledCapability(msg.capability)) return;
  if (!msg.provider || !msg.model) return;
  switch (msg.status) {
    case "running":
      await openRow(msg, options);
      return;
    case "completed":
    case "failed":
    case "cancelled":
      await closeRow(msg, options, state);
      return;
    default:
      return;
  }
}

async function openRow(
  msg: PredictionMessage,
  options: GenerationTrackerOptions
): Promise<void> {
  const origin = msg.origin;
  try {
    // Durable acceptance owns its row and fencing version. The legacy
    // message follower must never turn a webhook/recovery row back into a
    // provider-call-shaped update or overwrite its metadata.
    const existing = await options.store.getGeneration({
      userId: options.userId,
      id: msg.id
    });
    if (existing) return;
    const created = await options.store.createGenerationRecord({
      userId: options.userId,
      row: {
        id: msg.id,
        provider: msg.provider ?? "",
        model: msg.model ?? "",
        capability: msg.capability ?? null,
        node_id: msg.node_id ?? "",
        node_type: options.nodeType?.(msg.node_id) ?? "",
        workflow_id: msg.workflow_id ?? options.workflowId,
        project_id: options.projectId ?? null,
        document_id: options.documentId ?? null,
        surface: origin?.surface ?? null,
        thread_id: origin?.thread_id ?? null,
        tool_call_id: origin?.tool_call_id ?? null,
        request_id: origin?.request_id ?? null,
        job_id: origin?.job_id ?? null,
        status: "running",
        cost: null,
        parameters: msg.params ?? null,
        started_at: new Date().toISOString(),
        metadata: {
          capability: msg.capability ?? null,
          ...appRunGenerationMetadata(options.appRunContext)
        }
      }
    });
    // `conflict`: another writer opened the row between the read and the
    // write. That row is the one to close.
    if (!created.ok && created.error !== "conflict") {
      throw new Error(`Generation row not created: ${created.error}`);
    }
  } catch (err) {
    trackBoundedSet(unrecorded, msg.id);
    log.warn("Generation not recorded", {
      generation_id: msg.id,
      provider: msg.provider,
      model: msg.model,
      error: err instanceof Error ? err.message : String(err)
    });
  }
}

/** Accepted app generations finish independently of a script's message listener. */
export async function finalizeAcceptedAppRunGeneration(
  msg: PredictionMessage,
  options: GenerationTrackerOptions
): Promise<void> {
  const identity = options.appRunContext;
  if (
    !identity ||
    !isUnitBilledCapability(msg.capability) ||
    !["completed", "failed", "cancelled"].includes(msg.status)
  ) {
    return;
  }
  const row = await options.store.getGeneration({
    userId: identity.userId,
    id: msg.id
  });
  if (
    !row ||
    row.user_id !== identity.userId ||
    row.metadata?.app_run_id !== identity.appRunId ||
    row.lifecycle_owner === "durable"
  ) {
    return;
  }
  if (row.metadata?.app_run_finalized === true) {
    await reconcileFinalizedAppRunReceipt(row, msg, options);
    return;
  }
  await finishRow(row, msg, options, receiptCost(msg.receipt), true);
}

async function reconcileFinalizedAppRunReceipt(
  row: GenerationRecord,
  msg: PredictionMessage,
  options: GenerationTrackerOptions
): Promise<void> {
  const stated = receiptCost(msg.receipt);
  if ((row.reconciled_at ?? null) !== null || !stated) {
    return;
  }
  await updateRow(options.store, row, {
    cost: stated.amount,
    currency: stated.currency ?? "USD",
    billing_unit: stated.billing_unit ?? null,
    quantity: stated.quantity ?? null,
    unit_price: stated.unit_price ?? null,
    provider_request_id:
      msg.receipt?.provider_request_id ?? row.provider_request_id,
    reconciled_at: new Date().toISOString(),
    metadata: {
      ...row.metadata,
      price_source: "provider",
      unpriced_reason: null
    }
  });
  await refreshAppRunCost(row, options.appRuns);
}

async function closeRow(
  msg: PredictionMessage,
  options: GenerationTrackerOptions,
  state: GenerationTrackerState
): Promise<void> {
  if (unrecorded.has(msg.id)) {
    unrecorded.delete(msg.id);
    return;
  }
  const stated = receiptCost(msg.receipt);
  if (stated) state.receiptCostNodes.add(msg.node_id);
  else if (msg.status === "completed" && msg.node_id)
    state.seamRows.set(msg.node_id, msg.id);

  const row = await findRow(options.store, options.userId, msg.id);
  if (!row) {
    // The `running` message never reached this listener (attached late) or
    // the row vanished. Open and close in one write rather than lose it.
    await openRow(msg, options);
    if (unrecorded.has(msg.id)) {
      unrecorded.delete(msg.id);
      return;
    }
    const opened = await findRow(options.store, options.userId, msg.id);
    if (!opened) return;
    if (opened.lifecycle_owner === "durable") {
      await recordDurableCost(opened, msg, options, stated);
      return;
    }
    await finishRow(opened, msg, options, stated);
    return;
  }
  if (row.lifecycle_owner === "durable") {
    await recordDurableCost(row, msg, options, stated);
    return;
  }
  if (row.metadata?.app_run_finalized === true) {
    await reconcileFinalizedAppRunReceipt(row, msg, options);
    return;
  }
  await finishRow(row, msg, options, stated);
}

/**
 * Record accounting fields for a durable row without touching its durable
 * lifecycle state, then kick off background billing reconciliation.
 */
async function recordDurableCost(
  row: GenerationRecord,
  msg: PredictionMessage,
  options: GenerationTrackerOptions,
  stated: NonNullable<GenerationReceipt["cost"]> | null
): Promise<void> {
  const now = new Date().toISOString();
  const metadata = rowMetadata(row);
  let metadataChanged = false;
  const update: GenerationRecordUpdate = {};
  if (msg.duration != null && row.duration == null) {
    update.duration = msg.duration / 1000;
  }
  const providerRequestId =
    row.provider_request_id ?? msg.receipt?.provider_request_id ?? null;
  if (!row.provider_request_id && providerRequestId) {
    update.provider_request_id = providerRequestId;
  }
  if ((row.reconciled_at ?? null) === null) {
    if (stated) {
      update.cost = stated.amount;
      update.reconciled_at = now;
      update.currency = stated.currency ?? "USD";
      update.billing_unit = stated.billing_unit ?? null;
      update.quantity = stated.quantity ?? null;
      update.unit_price = stated.unit_price ?? null;
      metadata.price_source = "provider";
      metadata.unpriced_reason = null;
      metadataChanged = true;
    } else if (
      msg.status === "completed" &&
      msg.provider &&
      msg.model &&
      row.cost == null
    ) {
      const quantity = Math.max(
        1,
        msg.asset_ids?.length || row.asset_ids?.length || 1
      );
      const priced = priceGeneration({
        userId: options.userId,
        provider: msg.provider,
        model: msg.model,
        capability: msg.capability ?? row.capability ?? undefined,
        quantity,
        params: msg.params ?? {}
      });
      if (priced) {
        update.cost = priced.cost;
        update.currency = priced.currency;
        update.billing_unit = priced.billing_unit;
        update.quantity = priced.quantity;
        update.unit_price = priced.unit_price;
        metadata.price_source = "model-catalog";
        if (priced.breakdown) metadata.price_breakdown = priced.breakdown;
        if (priced.assumptions) metadata.price_assumptions = priced.assumptions;
        metadataChanged = true;
      } else {
        update.cost = null;
        update.billing_unit = msg.capability ?? row.capability ?? null;
        metadata.unpriced_reason = `No unit price for ${msg.provider}/${msg.model} in the model catalogs`;
        metadataChanged = true;
      }
    }
  }
  if (metadataChanged) {
    update.metadata = metadata as Record<string, unknown>;
  }
  let current = row;
  if (Object.keys(update).length > 0) {
    current =
      (await updateRow(options.store, row, update).catch(() => null)) ?? row;
  }
  if (appRunIdOf(current)) {
    await refreshAppRunCost(current, options.appRuns);
  }
  if (
    !stated &&
    current.provider_request_id &&
    (current.reconciled_at ?? null) === null
  ) {
    void reconcileRow(
      options.store,
      current,
      options.resolveSecret,
      options.appRuns
    ).catch(() => undefined);
  }
}

async function finishRow(
  row: GenerationRecord,
  msg: PredictionMessage,
  options: GenerationTrackerOptions,
  stated: NonNullable<GenerationReceipt["cost"]> | null,
  appRunFinalized = false
): Promise<void> {
  const now = new Date().toISOString();
  const metadata = rowMetadata(row);
  metadata.capability = msg.capability ?? null;
  if (appRunFinalized) {
    metadata.app_run_finalized = true;
  }
  if (
    typeof msg.data === "object" &&
    msg.data !== null &&
    "delivery" in msg.data
  ) {
    const delivery = generationDeliveryOf(msg.data.delivery);
    if (delivery) {
      metadata.delivery = delivery;
    }
  }
  const update: GenerationRecordUpdate = {
    status: msg.status,
    completed_at: now,
    error: msg.error ?? null,
    duration: msg.duration != null ? msg.duration / 1000 : (row.duration ?? null),
    provider_request_id:
      msg.receipt?.provider_request_id ?? row.provider_request_id ?? null
  };
  if (msg.status === "completed" && msg.asset_ids) {
    update.asset_ids = msg.asset_ids;
  }

  if (stated) {
    // The provider's own number wins over the catalog estimate.
    update.cost = stated.amount;
    update.reconciled_at = now;
    update.currency = stated.currency ?? "USD";
    update.billing_unit = stated.billing_unit ?? null;
    update.quantity = stated.quantity ?? null;
    update.unit_price = stated.unit_price ?? null;
    metadata.price_source = "provider";
  } else if (msg.status === "completed" && msg.provider && msg.model) {
    // One row per call; a call that produced several outputs (N variations
    // in one request) is priced per output.
    const priced = priceGeneration({
      userId: options.userId,
      provider: msg.provider,
      model: msg.model,
      capability: msg.capability,
      quantity: Math.max(1, msg.asset_ids?.length ?? 1),
      params: msg.params ?? {}
    });
    if (priced) {
      update.cost = priced.cost;
      update.currency = priced.currency;
      update.billing_unit = priced.billing_unit;
      update.quantity = priced.quantity;
      update.unit_price = priced.unit_price;
      metadata.price_source = "model-catalog";
      if (priced.breakdown) metadata.price_breakdown = priced.breakdown;
      if (priced.assumptions) metadata.price_assumptions = priced.assumptions;
    } else {
      update.cost = null;
      update.billing_unit = msg.capability ?? null;
      metadata.unpriced_reason = `No unit price for ${msg.provider}/${msg.model} in the model catalogs`;
    }
  }
  // A failed or cancelled call with no stated charge keeps `cost: null`: it
  // may still have been billed, and the reconciler answers that by request id.
  update.metadata = metadata as Record<string, unknown>;

  let closed: GenerationRecord;
  try {
    const written = await options.store.updateGenerationRecord({
      userId: row.user_id,
      id: row.id,
      set: update
    });
    if (!written.ok) {
      throw new Error(`Generation row not updated: ${written.error}`);
    }
    closed = written.row;
    await options.appRuns?.attachLegacy(closed);
    await refreshAppRunCost(closed, options.appRuns);
  } catch (err) {
    log.warn("Generation outcome not recorded", {
      generation_id: msg.id,
      status: msg.status,
      error: err instanceof Error ? err.message : String(err)
    });
    return;
  }

  if (
    msg.status === "completed" &&
    (!msg.asset_ids || msg.asset_ids.length === 0)
  ) {
    // A node returned an inline ref; the host's autosave links it later.
    const key = nodeKey(msg.origin?.job_id, msg.node_id);
    const pending = unlinkedByNode.get(key) ?? [];
    pending.push(msg.id);
    trackBoundedMap(unlinkedByNode, key, pending);
  }

  if (update.provider_request_id) {
    // First attempt now, detached; the queue worker owns the retries.
    void reconcileRow(options.store, closed, options.resolveSecret, options.appRuns).catch(
      () => undefined
    );
  }
}

/** Ids the tracker opened for a node that no asset has been linked to yet. */
export function generationsForNode(
  jobId: string | null | undefined,
  nodeId: string
): string[] {
  return [...(unlinkedByNode.get(nodeKey(jobId, nodeId)) ?? [])];
}

/** Stop offering these generation ids to the autosave. */
export function releaseUnlinkedGenerations(
  generationIds: readonly string[]
): void {
  for (const [key, pending] of unlinkedByNode) {
    const rest = pending.filter((id) => !generationIds.includes(id));
    if (rest.length === 0) unlinkedByNode.delete(key);
    else unlinkedByNode.set(key, rest);
  }
}

/**
 * Record which assets a generation produced, and stop offering those ids to
 * the autosave. A node that made several generations in one invocation
 * links all of them to the asset rather than guessing which one.
 */
export async function linkGenerationAssets(
  store: GenerationLedgerStore,
  userId: string,
  generationIds: readonly string[],
  assetIds: readonly string[],
  appRuns?: GenerationAppRunHooks
): Promise<void> {
  if (generationIds.length === 0 || assetIds.length === 0) return;
  releaseUnlinkedGenerations(generationIds);
  for (const id of generationIds) {
    try {
      const row = await store.getGeneration({ userId, id });
      if (!row) continue;
      if (row.lifecycle_owner === "durable") continue;
      const merged = [...new Set([...(row.asset_ids ?? []), ...assetIds])];
      const linked = await updateRow(store, row, { asset_ids: merged });
      if (linked) await appRuns?.attachLegacy(linked);
    } catch (err) {
      log.warn("Generation asset link not recorded", {
        generation_id: id,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }
}

/** The secret resolver a reconcile needs: the provider's API key, per user. */
export type ReconcileSecretResolver = (
  key: string,
  userId: string
) => Promise<string | null | undefined>;

export interface ReconcileOutcome {
  before: number | null;
  after: number | null;
  reconciled: boolean;
  reason?: string;
}

/** Resolve FAL's configured key for both its node and generic provider IDs. */
export function providerBillingSecretKey(provider: string): string {
  return provider === "fal_ai"
    ? "FAL_API_KEY"
    : `${provider.toUpperCase()}_API_KEY`;
}

/**
 * One reconcile attempt on one row. Increments the attempt counter, writes
 * the billed amount when the provider answers, marks the row `unavailable`
 * when no reconciler exists so it leaves the queue, and records the error
 * otherwise. The next attempt is scheduled by the backoff table. Every write
 * applies only while the attempt counter is the one this attempt read.
 */
export async function reconcileRow(
  store: GenerationLedgerStore,
  row: GenerationRecord,
  resolveSecret?:
    | ((key: string) => Promise<string | null | undefined>)
    | ReconcileSecretResolver,
  appRuns?: GenerationAppRunHooks
): Promise<ReconcileOutcome> {
  const before = row.cost ?? null;
  if (!row.provider_request_id) {
    return {
      before,
      after: before,
      reconciled: false,
      reason: "no request id"
    };
  }
  const reconciler = getCostReconciler(row.provider);
  const now = new Date();
  const metadata = rowMetadata(row);
  const readAttempts = row.reconcile_attempts ?? 0;
  const fence = { reconcile_attempts: readAttempts };
  if (!reconciler) {
    metadata.reconcile = "unavailable";
    await updateRow(
      store,
      row,
      {
        reconciled_at: now.toISOString(),
        metadata: { ...metadata }
      },
      fence
    );
    return {
      before,
      after: before,
      reconciled: false,
      reason: `no reconciler for ${row.provider}`
    };
  }
  const attempts = readAttempts + 1;
  const backoffMinutes =
    RECONCILE_BACKOFF_MINUTES[
      Math.min(attempts, RECONCILE_BACKOFF_MINUTES.length) - 1
    ];
  metadata.reconcile_next_at = new Date(
    now.getTime() + backoffMinutes * 60_000
  ).toISOString();
  try {
    const secretKey = providerBillingSecretKey(row.provider);
    const apiKey = await resolveSecret?.(secretKey, row.user_id);
    const actual = await reconciler({
      requestId: row.provider_request_id,
      endpointId: row.model ?? null,
      secrets: apiKey ? { [secretKey]: apiKey } : {}
    });
    if (!actual) {
      metadata.reconcile_error = "provider has no billing record yet";
      await updateRow(
        store,
        row,
        { reconcile_attempts: attempts, metadata: { ...metadata } },
        fence
      );
      return {
        before,
        after: before,
        reconciled: false,
        reason: "provider has no billing record yet"
      };
    }
    delete metadata.reconcile_error;
    delete metadata.reconcile_next_at;
    metadata.price_source = "provider-billing";
    await updateRow(
      store,
      row,
      {
        cost: actual.cost,
        currency: actual.currency ?? row.currency ?? null,
        quantity: actual.quantity ?? row.quantity ?? null,
        unit_price: actual.unit_price ?? row.unit_price ?? null,
        reconcile_attempts: attempts,
        reconciled_at: now.toISOString(),
        metadata: { ...metadata }
      },
      fence
    );
    await refreshAppRunCost(row, appRuns);
    return { before, after: actual.cost, reconciled: true };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    metadata.reconcile_error = reason;
    await updateRow(
      store,
      row,
      { reconcile_attempts: attempts, metadata: { ...metadata } },
      fence
    ).catch(() => undefined);
    log.warn("Failed to reconcile generation cost", {
      generation_id: row.id,
      provider: row.provider,
      attempt: attempts,
      error: reason
    });
    return { before, after: before, reconciled: false, reason };
  }
}

/** Reconcile one of the caller's generations now, outside the queue. */
export async function reconcileGeneration(
  store: GenerationLedgerStore,
  id: string,
  userId: string,
  resolveSecret: (key: string) => Promise<string | null | undefined>,
  appRuns?: GenerationAppRunHooks
): Promise<ReconcileOutcome & { found: boolean }> {
  const row = await store.getGeneration({ userId, id });
  if (!row) {
    return {
      found: false,
      before: null,
      after: null,
      reconciled: false,
      reason: "not found"
    };
  }
  return {
    found: true,
    ...(await reconcileRow(store, row, resolveSecret, appRuns))
  };
}

/**
 * Drain the reconcile queue once: every settled row with a request id and no
 * answer yet whose backoff has elapsed. Returns how many rows it touched.
 */
export async function drainReconcileQueue(
  store: GenerationMaintenanceStore,
  resolveSecret: ReconcileSecretResolver,
  limit = 50,
  appRuns?: GenerationAppRunHooks
): Promise<number> {
  const rows = await store.listGenerationsToReconcile({
    userId: null,
    maxAttempts: MAX_RECONCILE_ATTEMPTS,
    limit
  });
  const nowMs = Date.now();
  let touched = 0;
  for (const row of rows) {
    if ((row.reconcile_attempts ?? 0) >= MAX_RECONCILE_ATTEMPTS) continue;
    const nextAt = row.metadata?.reconcile_next_at;
    if (typeof nextAt === "string" && Date.parse(nextAt) > nowMs) continue;
    await reconcileRow(store, row, resolveSecret, appRuns);
    touched += 1;
  }
  return touched;
}

/**
 * Start the reconcile worker: one drain shortly after start (billing events
 * lag the request), then one per interval. Returns the stop function. A host
 * with no database never starts it; an eval attaches none.
 */
export function startGenerationReconcileWorker(opts: {
  store: GenerationMaintenanceStore;
  resolveSecret: ReconcileSecretResolver;
  appRuns?: GenerationAppRunHooks;
  intervalMs?: number;
  firstDelayMs?: number;
}): () => void {
  const intervalMs = opts.intervalMs ?? 5 * 60_000;
  const firstDelayMs = opts.firstDelayMs ?? 60_000;
  let stopped = false;
  const drain = (): void => {
    if (stopped) return;
    void drainReconcileQueue(
      opts.store,
      opts.resolveSecret,
      50,
      opts.appRuns
    ).catch((err: unknown) => {
      log.warn("Reconcile queue drain failed", {
        error: err instanceof Error ? err.message : String(err)
      });
    });
  };
  const first = setTimeout(drain, firstDelayMs);
  const timer = setInterval(drain, intervalMs);
  first.unref?.();
  timer.unref?.();
  return () => {
    stopped = true;
    clearTimeout(first);
    clearInterval(timer);
  };
}

/** Rows one sweep pass reads. A larger backlog closes over later passes. */
const SWEEP_BATCH = 500;

/**
 * Close the `running` rows a dead process left behind. Called once at host
 * start with the process start time; a row a live process is driving started
 * after that, so it cannot be caught. Returns how many rows it closed.
 */
export async function sweepInterruptedGenerations(
  store: GenerationMaintenanceStore,
  processStartIso: string
): Promise<number> {
  let swept = 0;
  for (;;) {
    const rows = await store.listInterruptedGenerations({
      userId: null,
      startedBefore: processStartIso,
      limit: SWEEP_BATCH
    });
    let closedThisPass = 0;
    for (const row of rows) {
      const closed = await updateRow(
        store,
        row,
        {
          status: "interrupted",
          completed_at: new Date().toISOString(),
          metadata: {
            ...(row.metadata ?? {}),
            interrupted_reason: "process restart"
          }
        },
        { status: "running" }
      ).catch(() => null);
      if (closed) closedThisPass += 1;
    }
    swept += closedThisPass;
    if (rows.length < SWEEP_BATCH || closedThisPass === 0) break;
  }
  if (swept > 0) {
    log.info("Swept interrupted generations", { count: swept });
  }
  return swept;
}

/** Test seam: forget the per-process bookkeeping. */
export function resetGenerationTrackerState(): void {
  unrecorded.clear();
  unlinkedByNode.clear();
}

async function refreshAppRunCost(
  row: GenerationRecord,
  appRuns: GenerationAppRunHooks | undefined
): Promise<void> {
  const runId = appRunIdOf(row);
  if (runId && appRuns) {
    await appRuns.refreshCost(row.user_id, runId);
  }
}
