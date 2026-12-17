/**
 * Prediction model -- tracks AI provider call costs and token usage.
 *
 * Port of Python's `nodetool.models.prediction`.
 */

import {
  eq,
  and,
  desc,
  gte,
  lt,
  lte,
  ne,
  inArray,
  sql,
  isNull,
  isNotNull
} from "drizzle-orm";
import { isShortResourceId } from "@nodetool-ai/protocol";
import { z } from "zod";
import {
  DBModel,
  ModelChangeEvent,
  createTimeOrderedUuid
} from "./base-model.js";
import { getPortableDb } from "./db-runtime.js";
import { predictions } from "./schema/predictions.js";
import { workflows } from "./schema/workflows.js";
import { providerKeySource } from "./user-quota.js";
import {
  DurablePrediction,
  GenerationAttempt,
  type DurableAttachmentStatus,
  type DurableGenerationInput,
  type DurableGenerationTransition
} from "./durable-generation.js";

const generationCursorSchema = z.object({
  created_at: z.string().min(1).max(100).refine((value) => Number.isFinite(Date.parse(value))),
  id: z.string().min(1).max(256)
}).strict();

function generationCursor(value: string): z.infer<typeof generationCursorSchema> {
  try {
    if (value.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(value)) {
      throw new Error("Invalid cursor encoding");
    }
    return generationCursorSchema.parse(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
  } catch {
    throw new RangeError("Invalid generation cursor");
  }
}

export { DurableGenerationIdempotencyConflictError } from "./durable-generation.js";
export type {
  DurableGenerationInput,
  DurableGenerationTransition
} from "./durable-generation.js";

export interface DurableAcceptance {
  generation: Prediction;
  created: boolean;
}

export interface AggregateResult {
  user_id: string;
  provider?: string | null;
  model?: string | null;
  total_cost: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_tokens: number;
  call_count: number;
  /** Calls recorded with no price — the totals above are a lower bound. */
  unpriced_count: number;
  /** Generations still open; excluded from every total above. */
  running_count: number;
  /** Generations a restart orphaned; their cost is whatever reconciled. */
  interrupted_count: number;
}

/** The filters `Prediction.listGenerations` accepts. */
export interface GenerationListFilter {
  projectId?: string;
  status?: string | null;
  provider?: string | null;
  capability?: string | null;
  threadId?: string | null;
  jobId?: string | null;
  /** ISO timestamp; rows created before it are left out. */
  since?: string | null;
  limit?: number;
  startKey?: string;
}

export interface PredictionReconciliationPatch {
  cost?: number | null;
  currency?: string | null;
  quantity?: number | null;
  unit_price?: number | null;
  reconcile_attempts?: number;
  reconciled_at?: string | null;
  metadata?: Record<string, unknown> | null;
}

/** Statuses a generation row can settle in. `running` is the only open one. */
export const TERMINAL_GENERATION_STATUSES: readonly string[] = [
  "completed",
  "failed",
  "cancelled",
  "interrupted"
];

/** How many reconcile attempts a row gets before it leaves the queue. */
export const MAX_RECONCILE_ATTEMPTS = 5;

/**
 * How many request ids one lookup may name.
 *
 * The client's pending list is already bounded per sequence or board, so this
 * is the second bound: a caller with a corrupt list asks for a page, not the
 * table.
 */
export const MAX_REQUEST_ID_LOOKUP = 128;

/**
 * The columns a project spend rollup reads off a ledger row — the projection
 * {@link Prediction.listSpendByProject} selects, and the shape
 * `project-summary`'s `SpendRow` consumes.
 */
export interface ProjectSpendRow {
  cost: number | null;
  document_id: string | null;
  node_type: string | null;
  billing_unit: string | null;
  metadata: Record<string, unknown> | null;
}

/**
 * The ledger rows of one project, document and spend category inputs,
 * summed. `usd` totals the priced rows and `unpriced` counts the rest.
 */
export interface ProjectSpendGroup {
  project_id: string;
  document_id: string | null;
  node_type: string | null;
  billing_unit: string | null;
  metadata: Record<string, unknown> | null;
  usd: number;
  unpriced: number;
}

export interface ProviderAggregateResult {
  provider: string;
  total_cost: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_tokens: number;
  call_count: number;
  unpriced_count: number;
}

export interface ModelAggregateResult {
  provider: string;
  model: string;
  total_cost: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_tokens: number;
  call_count: number;
  unpriced_count: number;
}

interface DashboardProviderResult {
  provider: string;
  total_cost: number;
  call_count: number;
}

interface DashboardModelResult {
  provider: string;
  model: string;
  total_cost: number;
  call_count: number;
}

interface DashboardDayResult {
  /** Local calendar day, `YYYY-MM-DD`. */
  date: string;
  /** Spend per provider for the day. */
  totals: Record<string, number>;
}

interface DashboardExecutionResult {
  id: string;
  node_id: string;
  node_type: string;
  workflow_id: string | null;
  workflow_name: string | null;
  provider: string;
  model: string;
  cost: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
  duration: number | null;
  status: string;
  created_at: string | null;
  capability: string | null;
  asset_ids: string[];
}

interface DashboardResult {
  window: { start: string; end: string; days: number };
  providers: DashboardProviderResult[];
  daily: DashboardDayResult[];
  models: DashboardModelResult[];
  stats: {
    total_cost: number;
    call_count: number;
    failed_count: number;
    avg_per_call: number;
    top_model: DashboardModelResult | null;
    prior_total_cost: number;
    delta_fraction: number | null;
    running_count: number;
    interrupted_count: number;
  };
  executions: DashboardExecutionResult[];
}

const DAY_MS = 86_400_000;
const pad2 = (n: number): string => String(n).padStart(2, "0");
const localDayString = (localMs: number): string => {
  const d = new Date(localMs);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(
    d.getUTCDate()
  )}`;
};

export class Prediction extends DBModel {
  static override table = predictions;

  declare id: string;
  declare user_id: string;
  declare node_id: string;
  declare node_type: string;
  declare provider: string;
  declare model: string;
  declare workflow_id: string | null;
  declare project_id: string | null;
  declare document_id: string | null;
  declare error: string | null;
  declare logs: string | null;
  declare status: string;
  declare cost: number | null;
  declare input_tokens: number | null;
  declare output_tokens: number | null;
  declare total_tokens: number | null;
  declare cached_tokens: number | null;
  declare reasoning_tokens: number | null;
  declare billing_unit: string | null;
  declare quantity: number | null;
  declare unit_price: number | null;
  declare currency: string | null;
  declare provider_request_id: string | null;
  declare capability: string | null;
  declare surface: string | null;
  declare thread_id: string | null;
  declare tool_call_id: string | null;
  declare request_id: string | null;
  declare job_id: string | null;
  declare asset_ids: string[] | null;
  declare reconciled_at: string | null;
  declare reconcile_attempts: number;
  declare created_at: string | null;
  declare started_at: string | null;
  declare completed_at: string | null;
  declare duration: number | null;
  declare hardware: string | null;
  declare input_size: number | null;
  declare output_size: number | null;
  declare preset_ids: string[] | null;
  declare preset_warnings: string[] | null;
  declare parameters: Record<string, unknown> | null;
  declare metadata: Record<string, unknown> | null;
  declare idempotency_key: string | null;
  declare input_fingerprint: string | null;
  declare lifecycle_owner: string;
  declare submission_status: string;
  declare provider_status: string;
  declare output_status: string;
  declare attachment_status: string;
  declare accepted_at: string | null;
  declare lease_owner: string | null;
  declare lease_expires_at: string | null;
  declare lease_version: number;
  declare next_check_at: string | null;
  declare attempt_count: number;
  declare cancel_requested_at: string | null;
  declare key_source: string | null;

  constructor(data: Record<string, unknown>) {
    super(data);
    const now = new Date().toISOString();
    this.id ??= createTimeOrderedUuid();
    this.created_at ??= now;
    this.node_id ??= "";
    this.node_type ??= "";
    this.provider ??= "";
    this.model ??= "";
    this.status ??= "pending";
    this.workflow_id ??= null;
    this.project_id ??= null;
    this.document_id ??= null;
    this.error ??= null;
    this.logs ??= null;
    this.preset_ids ??= null;
    this.preset_warnings ??= null;
    this.cost ??= null;
    this.input_tokens ??= null;
    this.output_tokens ??= null;
    this.total_tokens ??= null;
    this.cached_tokens ??= null;
    this.reasoning_tokens ??= null;
    this.billing_unit ??= null;
    this.quantity ??= null;
    this.unit_price ??= null;
    this.currency ??= null;
    this.provider_request_id ??= null;
    this.capability ??= null;
    this.surface ??= null;
    this.thread_id ??= null;
    this.tool_call_id ??= null;
    this.request_id ??= null;
    this.job_id ??= null;
    this.asset_ids ??= null;
    this.reconciled_at ??= null;
    this.reconcile_attempts ??= 0;
    this.started_at ??= null;
    this.completed_at ??= null;
    this.duration ??= null;
    this.hardware ??= null;
    this.input_size ??= null;
    this.output_size ??= null;
    this.parameters ??= null;
    this.metadata ??= null;
    this.idempotency_key ??= null;
    this.input_fingerprint ??= null;
    this.lifecycle_owner ??= "legacy";
    this.submission_status ??= "accepted";
    this.provider_status ??= "unknown";
    this.output_status ??= "pending";
    this.attachment_status ??= "pending";
    this.accepted_at ??= null;
    this.lease_owner ??= null;
    this.lease_expires_at ??= null;
    this.lease_version ??= 0;
    this.next_check_at ??= null;
    this.attempt_count ??= 0;
    this.cancel_requested_at ??= null;
    this.key_source ??= null;
  }

  /**
   * A new row records whose key paid, so a quota can leave out spend on the
   * user's own keys. Best-effort: a row that cannot tell is written without
   * it, and counts as the server's.
   */
  protected override async persist(event: ModelChangeEvent): Promise<this> {
    if (
      event === ModelChangeEvent.CREATED &&
      this.key_source === null &&
      this.user_id &&
      this.provider
    ) {
      try {
        this.key_source = await providerKeySource(this.user_id, this.provider);
      } catch {
        this.key_source = null;
      }
    }
    return super.persist(event);
  }

  static async acceptGeneration(
    input: DurableGenerationInput
  ): Promise<DurableAcceptance> {
    const accepted = await DurablePrediction.acceptGeneration(input);
    return {
      generation: new Prediction(accepted.generation),
      created: accepted.created
    };
  }

  static async acceptGenerationWithAttempt(
    input: DurableGenerationInput
  ): Promise<DurableAcceptance & { attempt: GenerationAttempt }> {
    const accepted = await DurablePrediction.acceptGenerationWithAttempt(input);
    return {
      generation: new Prediction(accepted.generation),
      attempt: accepted.attempt,
      created: accepted.created
    };
  }

  static async claimGenerationLease(
    id: string,
    workerId: string,
    now: string,
    expiresAt: string
  ): Promise<Prediction | null> {
    const claimed = await DurablePrediction.claimGenerationLease(
      id,
      workerId,
      now,
      expiresAt
    );
    return claimed ? new Prediction(claimed) : null;
  }

  static async renewGenerationLease(
    id: string,
    workerId: string,
    version: number,
    expiresAt: string,
    ownerId?: string
  ): Promise<boolean> {
    return DurablePrediction.renewGenerationLease(
      id,
      workerId,
      version,
      expiresAt,
      ownerId
    );
  }

  static async releaseGenerationLease(
    id: string,
    workerId: string,
    version: number
  ): Promise<boolean> {
    return DurablePrediction.releaseGenerationLease(id, workerId, version);
  }

  static async bindProviderRequest(
    id: string,
    workerId: string,
    version: number,
    providerRequestId: string,
    ownerId?: string
  ): Promise<boolean> {
    return DurablePrediction.bindProviderRequest(
      id,
      workerId,
      version,
      providerRequestId,
      ownerId
    );
  }

  static async settleAttachments(
    id: string,
    status: Extract<
      DurableAttachmentStatus,
      "attached" | "superseded" | "target_deleted"
    >
  ): Promise<boolean> {
    return DurablePrediction.settleAttachments(id, status);
  }

  static async transitionDurable(
    id: string,
    workerId: string,
    version: number,
    update: DurableGenerationTransition,
    ownerId?: string
  ): Promise<Prediction | null> {
    const transitioned = await DurablePrediction.transitionDurable(
      id,
      workerId,
      version,
      update,
      ownerId
    );
    return transitioned ? new Prediction(transitioned) : null;
  }

  static async recoverableGenerations(
    now: string,
    limit = 100
  ): Promise<Prediction[]> {
    const rows = await DurablePrediction.recoverableGenerations(now, limit);
    return rows.map((value: Record<string, unknown>) => new Prediction(value));
  }

  static async requestCancellation(
    id: string,
    userId: string,
    now?: string
  ): Promise<boolean> {
    return DurablePrediction.requestCancellation(id, userId, now);
  }

  static async patchReconciliation(
    id: string,
    patch: PredictionReconciliationPatch,
    expectedAttempts?: number
  ): Promise<boolean> {
    const db = getPortableDb();
    const updated = await db
      .update(predictions)
      .set(patch)
      .where(
        expectedAttempts === undefined
          ? eq(predictions.id, id)
          : and(
              eq(predictions.id, id),
              eq(predictions.reconcile_attempts, expectedAttempts)
            )
      )
      .returning({ id: predictions.id });
    return updated.length > 0;
  }

  /** Find a prediction by ID. */
  static async find(predictionId: string): Promise<Prediction | null> {
    return Prediction.get<Prediction>(predictionId);
  }

  /**
   * Find a generation for the recovery worker. `parameters` is not loaded and
   * reads as null, because it can embed megabytes of media. Read the full row
   * with {@link Prediction.find} when the parameters are needed.
   */
  static async findForRecovery(id: string): Promise<Prediction | null> {
    const row = await DurablePrediction.findForRecovery(id);
    return row ? new Prediction(row) : null;
  }

  /**
   * Find one of the caller's own rows. The user id is in the WHERE, so an id
   * that belongs to someone else reads as absent rather than as theirs.
   */
  static async findForUser(
    userId: string,
    predictionId: string
  ): Promise<Prediction | null> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(predictions)
      .where(
        and(eq(predictions.id, predictionId), eq(predictions.user_id, userId))
      )
      .limit(1);
    const row = rows[0];
    return row ? new Prediction(row) : null;
  }

  /** Resolve an exact ID or unique short ID inside the caller's project scope. */
  static async resolveForUser(
    userId: string,
    predictionId: string,
    projectId?: string
  ): Promise<{ row: Prediction | null; ambiguous: boolean }> {
    const db = getPortableDb();
    const scope = and(eq(predictions.user_id, userId), projectId === undefined ? undefined : eq(predictions.project_id, projectId));
    const exact = await db.select().from(predictions).where(and(scope, eq(predictions.id, predictionId))).limit(1);
    if (exact[0]) { return { row: new Prediction(exact[0]), ambiguous: false }; }
    if (!isShortResourceId(predictionId)) { return { row: null, ambiguous: false }; }
    const matches = await db.select().from(predictions)
      .where(and(scope, sql`${predictions.id} LIKE ${`${predictionId}%`}`)).limit(2);
    return { row: matches.length === 1 ? new Prediction(matches[0]) : null, ambiguous: matches.length > 1 };
  }

  /**
   * The caller's generations, newest first, filtered and cursor-paged the way
   * {@link paginate} is. `user_id` is always in the WHERE.
   */
  static async listGenerations(
    userId: string,
    filter: GenerationListFilter = {}
  ): Promise<[Prediction[], string]> {
    const limit = Math.max(1, Math.min(filter.limit ?? 50, 500));
    const db = getPortableDb();
    const conditions = [eq(predictions.user_id, userId)];
    if (filter.status) {
      // Filter on the public lifecycle state, not the provider's last raw
      // status. In particular, a provider success whose output is still
      // saving is recovering rather than completed.
      const publicStatus = sql<string>`CASE
        WHEN ${predictions.status} = 'interrupted' THEN 'interrupted'
        WHEN ${predictions.lifecycle_owner} <> 'durable' THEN ${predictions.status}
        WHEN ${predictions.output_status} = 'ready' AND (${predictions.provider_status} IN ('failed', 'cancelled') OR ${predictions.status} = 'failed') THEN 'needs_attention'
        WHEN ${predictions.provider_status} = 'succeeded' AND ${predictions.output_status} = 'ready' THEN 'completed'
        WHEN ${predictions.provider_status} = 'cancelled' THEN 'cancelled'
        WHEN ${predictions.status} = 'cancelled' THEN CASE WHEN ${predictions.provider_status} = 'succeeded' THEN 'recovering' ELSE 'cancelled' END
        WHEN ${predictions.status} = 'failed' OR ${predictions.provider_status} = 'failed' THEN 'failed'
        WHEN ${predictions.output_status} = 'unavailable' OR ${predictions.output_status} = 'retrying' OR (${predictions.attachment_status} = 'retrying' AND ${predictions.output_status} = 'pending') OR ${predictions.submission_status} = 'submission_unknown' THEN 'needs_attention'
        WHEN ${predictions.status} = 'needs_attention' THEN 'needs_attention'
        WHEN ${predictions.status} = 'recovering' THEN 'recovering'
        WHEN ${predictions.status} = 'completed' OR ${predictions.provider_status} = 'succeeded' THEN 'recovering'
        WHEN ${predictions.provider_status} IN ('running', 'queued') OR ${predictions.submission_status} = 'submitted' THEN 'running'
        WHEN ${predictions.cancel_requested_at} IS NOT NULL THEN 'running'
        ELSE 'pending'
      END`;
      conditions.push(eq(publicStatus, filter.status));
    }
    if (filter.projectId !== undefined)
      conditions.push(eq(predictions.project_id, filter.projectId));
    if (filter.provider)
      conditions.push(eq(predictions.provider, filter.provider));
    if (filter.capability)
      conditions.push(eq(predictions.capability, filter.capability));
    if (filter.threadId)
      conditions.push(eq(predictions.thread_id, filter.threadId));
    if (filter.jobId) conditions.push(eq(predictions.job_id, filter.jobId));
    if (filter.since)
      conditions.push(gte(predictions.created_at, filter.since));
    if (filter.startKey) {
      // Previously emitted cursors named a row. Keep those readable while new
      // cursors also survive deletion of their anchor row.
      const legacy = await Prediction.findForUser(userId, filter.startKey);
      const cursor = legacy?.created_at
        ? { created_at: legacy.created_at, id: legacy.id }
        : generationCursor(filter.startKey);
      conditions.push(sql`(${predictions.created_at} < ${cursor.created_at} OR (${predictions.created_at} = ${cursor.created_at} AND ${predictions.id} < ${cursor.id}))`);
    }
    const rows = await db
      .select()
      .from(predictions)
      .where(and(...conditions))
      .orderBy(desc(predictions.created_at), desc(predictions.id))
      .limit(limit + 1);
    const items = rows.map((r: Record<string, unknown>) => new Prediction(r));
    if (items.length <= limit) return [items, ""];
    items.pop();
    const last = items[items.length - 1];
    return [items, last ? Buffer.from(JSON.stringify({ created_at: last.created_at, id: last.id })).toString("base64url") : ""];
  }

  /**
   * Close a running generation as cancelled. One UPDATE with the id, the user
   * id and `status = 'running'` in the WHERE — the same shape as
   * `Job.markCancelledIfActive` — so someone else's row and an already-settled
   * row both come back `false` without this code ever holding the row.
   */
  static async markCancelledIfRunning(
    predictionId: string,
    userId: string
  ): Promise<boolean> {
    const db = getPortableDb();
    const now = new Date().toISOString();
    const rows = await db
      .update(predictions)
      .set({ status: "cancelled", completed_at: now })
      .where(
        and(
          eq(predictions.id, predictionId),
          eq(predictions.user_id, userId),
          eq(predictions.status, "running")
        )
      )
      .returning({ id: predictions.id });
    return rows.length > 0;
  }

  /**
   * The generations a set of RPC request ids produced, for this user only.
   *
   * What a reconnecting client asks: it persisted the request ids it sent and
   * needs their outcomes, because the `rpc_response` frames went to a socket
   * that no longer exists. Scoped by `user_id` so one caller cannot read
   * another's rows by guessing an id, and capped so a client with a corrupt
   * pending list cannot ask for the whole table.
   *
   * Newest first per id: a request id is a UUID the client mints per send, so
   * a duplicate means a retry, and the latest row is the one that matters.
   */
  static async byRequestIds(
    userId: string,
    requestIds: readonly string[]
  ): Promise<Prediction[]> {
    const ids = [...new Set(requestIds.filter((id) => id.length > 0))].slice(
      0,
      MAX_REQUEST_ID_LOOKUP
    );
    if (ids.length === 0) {
      return [];
    }
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(predictions)
      .where(
        and(
          eq(predictions.user_id, userId),
          inArray(predictions.request_id, ids)
        )
      )
      .orderBy(desc(predictions.created_at));
    return rows.map((r: Record<string, unknown>) => new Prediction(r));
  }

  /**
   * Rows whose provider charge can still be looked up: a request id, not yet
   * reconciled, under the attempt cap, and settled. The queue is this query,
   * so it survives a restart. Oldest first, so a row is not starved.
   */
  static async reconcileQueue(limit = 100): Promise<Prediction[]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(predictions)
      .where(
        and(
          isNotNull(predictions.provider_request_id),
          isNull(predictions.reconciled_at),
          lt(predictions.reconcile_attempts, MAX_RECONCILE_ATTEMPTS),
          inArray(predictions.status, [...TERMINAL_GENERATION_STATUSES])
        )
      )
      .orderBy(predictions.created_at)
      .limit(Math.max(1, limit));
    return rows.map((r: Record<string, unknown>) => new Prediction(r));
  }

  /**
   * Set columns on one of the user's rows, only while each column of
   * `expect` holds the given value. Returns the row it wrote, or null when
   * the row is missing, foreign, or a condition failed.
   */
  static async updateForUserIf(
    userId: string,
    id: string,
    set: Record<string, unknown>,
    expect: {
      status?: string;
      lifecycle_owner?: string;
      reconcile_attempts?: number;
    } = {}
  ): Promise<Prediction | null> {
    const db = getPortableDb();
    const predicates = [eq(predictions.id, id), eq(predictions.user_id, userId)];
    if (expect.status !== undefined) {
      predicates.push(eq(predictions.status, expect.status));
    }
    if (expect.lifecycle_owner !== undefined) {
      predicates.push(eq(predictions.lifecycle_owner, expect.lifecycle_owner));
    }
    if (expect.reconcile_attempts !== undefined) {
      predicates.push(
        eq(predictions.reconcile_attempts, expect.reconcile_attempts)
      );
    }
    const rows = await db
      .update(predictions)
      .set(set)
      .where(and(...predicates))
      .returning();
    return rows[0] ? new Prediction(rows[0]) : null;
  }

  /**
   * The running rows the durable lifecycle does not own that started before
   * `startedBeforeIso`, at most `limit`. A read: the caller closes each one.
   */
  static async interruptedCandidates(
    startedBeforeIso: string,
    limit: number,
    userId: string | null = null
  ): Promise<Prediction[]> {
    const db = getPortableDb();
    const predicates = [
      eq(predictions.status, "running"),
      ne(predictions.lifecycle_owner, "durable"),
      lt(predictions.started_at, startedBeforeIso)
    ];
    if (userId !== null) predicates.push(eq(predictions.user_id, userId));
    const rows = await db
      .select()
      .from(predictions)
      .where(and(...predicates))
      .orderBy(predictions.started_at)
      .limit(Math.max(1, limit));
    return rows.map((r: Record<string, unknown>) => new Prediction(r));
  }

  /**
   * Close the running rows a dead process left behind. A row a live process
   * is driving started after that process did, so `startedBeforeIso` — the
   * process start — cannot catch a real run. Returns the rows it closed.
   */
  static async sweepInterrupted(
    startedBeforeIso: string
  ): Promise<Prediction[]> {
    const db = getPortableDb();
    const now = new Date().toISOString();
    const rows = await db
      .update(predictions)
      .set({ status: "interrupted", completed_at: now })
      .where(
        and(
          eq(predictions.status, "running"),
          ne(predictions.lifecycle_owner, "durable"),
          lt(predictions.started_at, startedBeforeIso)
        )
      )
      .returning();
    return rows.map((r: Record<string, unknown>) => new Prediction(r));
  }

  /**
   * Every ledger row attributed to one project, newest first. Rows written
   * before the run knew a project carry a null `project_id` and are not here —
   * the project's total is a lower bound in exactly that case, which is the
   * same convention an unpriced row already sets.
   */
  static async listByProject(
    userId: string,
    projectId: string,
    limit = 1000
  ): Promise<Prediction[]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(predictions)
      .where(
        and(
          eq(predictions.user_id, userId),
          eq(predictions.project_id, projectId)
        )
      )
      .orderBy(desc(predictions.created_at))
      .limit(limit);
    return rows.map((r: Record<string, unknown>) => new Prediction(r));
  }

  /**
   * The same rows as {@link listByProject}, projected to the five columns a
   * project rollup reads. A ledger row carries `logs`, `parameters` and
   * `metadata` as text the driver parses per row, and the rollup reads none of
   * the first two — at twenty thousand rows per project, times a hundred
   * projects in `projects.summaries`, that hydration is the whole cost of the
   * call.
   */
  static async listSpendByProject(
    userId: string,
    projectId: string,
    limit = 1000
  ): Promise<ProjectSpendRow[]> {
    const db = getPortableDb();
    return db
      .select({
        cost: predictions.cost,
        document_id: predictions.document_id,
        node_type: predictions.node_type,
        billing_unit: predictions.billing_unit,
        metadata: predictions.metadata
      })
      .from(predictions)
      .where(
        and(
          eq(predictions.user_id, userId),
          eq(predictions.project_id, projectId),
          ne(predictions.status, "running")
        )
      )
      .orderBy(desc(predictions.created_at))
      .limit(limit);
  }

  /**
   * Priced spend and unpriced calls for a few of a project's documents,
   * summed by the database. A card shows one document's share, so reading the
   * whole ledger to total a handful of ids is the cost this avoids.
   */
  static async spendByDocuments(
    userId: string,
    projectId: string,
    documentIds: readonly string[]
  ): Promise<Map<string, { usd: number; unpriced: number }>> {
    const totals = new Map<string, { usd: number; unpriced: number }>();
    if (documentIds.length === 0) return totals;
    const db = getPortableDb();
    const rows = await db
      .select({
        document_id: predictions.document_id,
        usd: sql<number | string | null>`SUM(${predictions.cost})`,
        unpriced: sql<
          number | string
        >`SUM(CASE WHEN ${predictions.cost} IS NULL THEN 1 ELSE 0 END)`
      })
      .from(predictions)
      .where(
        and(
          eq(predictions.user_id, userId),
          eq(predictions.project_id, projectId),
          ne(predictions.status, "running"),
          inArray(predictions.document_id, [...documentIds])
        )
      )
      .groupBy(predictions.document_id);
    for (const row of rows) {
      if (!row.document_id) continue;
      // PostgreSQL returns an integer SUM as a bigint string.
      totals.set(row.document_id, {
        usd: Number(row.usd ?? 0),
        unpriced: Number(row.unpriced)
      });
    }
    return totals;
  }

  /**
   * A user's settled spend in some projects, summed by the database into one
   * row per project, document and spend category inputs. The project list
   * shows a total per card; reading every ledger row of every project to sum
   * them was most of that call's cost.
   */
  static async spendGroupsByProject(
    userId: string,
    projectIds: readonly string[]
  ): Promise<ProjectSpendGroup[]> {
    if (projectIds.length === 0) return [];
    const db = getPortableDb();
    const rows = await db
      .select({
        project_id: predictions.project_id,
        document_id: predictions.document_id,
        node_type: predictions.node_type,
        billing_unit: predictions.billing_unit,
        metadata: predictions.metadata,
        usd: sql<number | string | null>`SUM(${predictions.cost})`,
        unpriced: sql<
          number | string
        >`SUM(CASE WHEN ${predictions.cost} IS NULL THEN 1 ELSE 0 END)`
      })
      .from(predictions)
      .where(
        and(
          eq(predictions.user_id, userId),
          inArray(predictions.project_id, [...projectIds]),
          ne(predictions.status, "running")
        )
      )
      .groupBy(
        predictions.project_id,
        predictions.document_id,
        predictions.node_type,
        predictions.billing_unit,
        predictions.metadata
      );
    // PostgreSQL returns an integer SUM as a bigint string.
    return rows.map((row) => ({
      project_id: row.project_id ?? "",
      document_id: row.document_id,
      node_type: row.node_type,
      billing_unit: row.billing_unit,
      metadata: row.metadata,
      usd: Number(row.usd ?? 0),
      unpriced: Number(row.unpriced)
    }));
  }

  static async paginate(
    userId: string,
    opts: {
      provider?: string | null;
      model?: string | null;
      limit?: number;
      startKey?: string;
    } = {}
  ): Promise<[Prediction[], string]> {
    const { limit = 50, provider, model, startKey } = opts;
    const db = getPortableDb();

    const conditions = [eq(predictions.user_id, userId)];
    if (provider) conditions.push(eq(predictions.provider, provider));
    if (model) conditions.push(eq(predictions.model, model));
    // Seek past the cursor row so costs.list "load more" advances instead of
    // re-returning the same first page forever.
    if (startKey) {
      const cursorRow = await Prediction.get<Prediction>(startKey);
      if (cursorRow && cursorRow.user_id === userId && cursorRow.created_at) {
        conditions.push(lt(predictions.created_at, cursorRow.created_at));
      }
    }

    const rows = await db
      .select()
      .from(predictions)
      .where(and(...conditions))
      .orderBy(desc(predictions.created_at))
      .limit(limit + 1);

    const items = rows.map((r: Record<string, unknown>) => new Prediction(r));
    if (items.length <= limit) return [items, ""];
    items.pop();
    const cursor = items[items.length - 1]?.id ?? "";
    return [items, cursor];
  }

  static async aggregateByUser(
    userId: string,
    opts?: { provider?: string | null; model?: string | null }
  ): Promise<AggregateResult> {
    const db = getPortableDb();
    const conditions = [eq(predictions.user_id, userId)];
    if (opts?.provider)
      conditions.push(eq(predictions.provider, opts.provider));
    if (opts?.model) conditions.push(eq(predictions.model, opts.model));

    const rows = await db
      .select()
      .from(predictions)
      .where(and(...conditions))
      .limit(10000);

    let total_cost = 0;
    let total_input_tokens = 0;
    let total_output_tokens = 0;
    let total_tokens = 0;
    let unpriced_count = 0;
    let running_count = 0;
    let interrupted_count = 0;
    let call_count = 0;

    for (const p of rows) {
      // An open generation is neither spend nor unpriced yet.
      if (p.status === "running") {
        running_count += 1;
        continue;
      }
      if (p.status === "interrupted") interrupted_count += 1;
      call_count += 1;
      total_cost += (p.cost as number) ?? 0;
      total_input_tokens += (p.input_tokens as number) ?? 0;
      total_output_tokens += (p.output_tokens as number) ?? 0;
      total_tokens += (p.total_tokens as number) ?? 0;
      if (p.cost == null) unpriced_count += 1;
    }

    return {
      user_id: userId,
      provider: opts?.provider ?? null,
      model: opts?.model ?? null,
      total_cost,
      total_input_tokens,
      total_output_tokens,
      total_tokens,
      call_count,
      unpriced_count,
      running_count,
      interrupted_count
    };
  }

  static async aggregateByProvider(
    userId: string
  ): Promise<ProviderAggregateResult[]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(predictions)
      .where(
        and(eq(predictions.user_id, userId), ne(predictions.status, "running"))
      )
      .limit(10000);

    const groups = new Map<string, ProviderAggregateResult>();
    for (const p of rows) {
      const prov = p.provider;
      let entry = groups.get(prov);
      if (!entry) {
        entry = {
          provider: prov,
          total_cost: 0,
          total_input_tokens: 0,
          total_output_tokens: 0,
          total_tokens: 0,
          call_count: 0,
          unpriced_count: 0
        };
        groups.set(prov, entry);
      }
      entry.total_cost += (p.cost as number) ?? 0;
      entry.total_input_tokens += (p.input_tokens as number) ?? 0;
      entry.total_output_tokens += (p.output_tokens as number) ?? 0;
      entry.total_tokens += (p.total_tokens as number) ?? 0;
      entry.call_count += 1;
      if (p.cost == null) entry.unpriced_count += 1;
    }

    return [...groups.values()];
  }

  static async aggregateByModel(
    userId: string,
    opts?: { provider?: string | null }
  ): Promise<ModelAggregateResult[]> {
    const db = getPortableDb();
    const conditions = [
      eq(predictions.user_id, userId),
      ne(predictions.status, "running")
    ];
    if (opts?.provider)
      conditions.push(eq(predictions.provider, opts.provider));

    const rows = await db
      .select()
      .from(predictions)
      .where(and(...conditions))
      .limit(10000);

    const groups = new Map<string, ModelAggregateResult>();
    for (const p of rows) {
      const prov = p.provider;
      const mod = p.model;
      const key = `${prov}::${mod}`;
      let entry = groups.get(key);
      if (!entry) {
        entry = {
          provider: prov,
          model: mod,
          total_cost: 0,
          total_input_tokens: 0,
          total_output_tokens: 0,
          total_tokens: 0,
          call_count: 0,
          unpriced_count: 0
        };
        groups.set(key, entry);
      }
      entry.total_cost += (p.cost as number) ?? 0;
      entry.total_input_tokens += (p.input_tokens as number) ?? 0;
      entry.total_output_tokens += (p.output_tokens as number) ?? 0;
      entry.total_tokens += (p.total_tokens as number) ?? 0;
      entry.call_count += 1;
      if (p.cost == null) entry.unpriced_count += 1;
    }

    return [...groups.values()];
  }

  /**
   * Aggregate everything the cost dashboard needs for a trailing window in a
   * couple of queries: per-provider totals, a per-provider daily series,
   * per-model totals, headline stats (incl. prior-window delta) and the most
   * recent executions with workflow names resolved.
   *
   * Days are bucketed in the viewer's local calendar via `tzOffsetMinutes`
   * (the client's `Date.getTimezoneOffset()`). `created_at` is an ISO string,
   * which sorts chronologically, so the range filter works as a lexical
   * comparison.
   */
  static async aggregateDashboard(
    userId: string,
    opts: {
      days?: number;
      tzOffsetMinutes?: number;
      executionsLimit?: number;
    } = {}
  ): Promise<DashboardResult> {
    const days = opts.days ?? 14;
    const tzMs = (opts.tzOffsetMinutes ?? 0) * 60_000;
    const execLimit = opts.executionsLimit ?? 200;
    const db = getPortableDb();

    const nowMs = Date.now();
    const todayLocalMidnight = Math.floor((nowMs - tzMs) / DAY_MS) * DAY_MS;
    const startLocal = todayLocalMidnight - (days - 1) * DAY_MS;
    const startUtcMs = startLocal + tzMs;
    const priorStartUtcMs = startUtcMs - days * DAY_MS;

    const startIso = new Date(startUtcMs).toISOString();
    const endIso = new Date(nowMs).toISOString();
    const priorStartIso = new Date(priorStartUtcMs).toISOString();

    const [rows, priorRows] = await Promise.all([
      db
        .select()
        .from(predictions)
        .where(
          and(
            eq(predictions.user_id, userId),
            gte(predictions.created_at, startIso),
            lte(predictions.created_at, endIso)
          )
        )
        .orderBy(desc(predictions.created_at))
        .limit(20000),
      db
        .select({ cost: predictions.cost })
        .from(predictions)
        .where(
          and(
            eq(predictions.user_id, userId),
            ne(predictions.status, "running"),
            gte(predictions.created_at, priorStartIso),
            lt(predictions.created_at, startIso)
          )
        )
        .limit(20000)
    ]);

    let prior_total_cost = 0;
    for (const r of priorRows) prior_total_cost += (r.cost as number) ?? 0;

    const daily: DashboardDayResult[] = Array.from(
      { length: days },
      (_, i) => ({
        date: localDayString(startLocal + i * DAY_MS),
        totals: {}
      })
    );

    const providerMap = new Map<string, DashboardProviderResult>();
    const modelMap = new Map<string, DashboardModelResult>();
    let total_cost = 0;
    let failed_count = 0;
    let running_count = 0;
    let interrupted_count = 0;
    let call_count = 0;

    for (const p of rows) {
      const status = p.status ?? "";
      // An open generation has no cost yet and is not a call that settled.
      if (status === "running") {
        running_count += 1;
        continue;
      }
      const cost = (p.cost as number) ?? 0;
      const provider = p.provider || "unknown";
      const model = p.model || "unknown";
      call_count += 1;
      total_cost += cost;
      if (status === "failed" || status === "error") failed_count += 1;
      if (status === "interrupted") interrupted_count += 1;

      let pe = providerMap.get(provider);
      if (!pe) {
        pe = { provider, total_cost: 0, call_count: 0 };
        providerMap.set(provider, pe);
      }
      pe.total_cost += cost;
      pe.call_count += 1;

      const mkey = `${provider}::${model}`;
      let me = modelMap.get(mkey);
      if (!me) {
        me = { provider, model, total_cost: 0, call_count: 0 };
        modelMap.set(mkey, me);
      }
      me.total_cost += cost;
      me.call_count += 1;

      const created = p.created_at;
      if (created) {
        const idx = Math.floor(
          (Date.parse(created) - tzMs - startLocal) / DAY_MS
        );
        if (idx >= 0 && idx < days) {
          const bucket = daily[idx].totals;
          bucket[provider] = (bucket[provider] ?? 0) + cost;
        }
      }
    }

    const providers = [...providerMap.values()].sort(
      (a, b) => b.total_cost - a.total_cost
    );
    const models = [...modelMap.values()].sort(
      (a, b) => b.total_cost - a.total_cost
    );

    const delta_fraction =
      prior_total_cost > 0
        ? (total_cost - prior_total_cost) / prior_total_cost
        : null;

    const recent = rows.slice(0, execLimit);
    const wfIdSet = new Set<string>();
    for (const p of recent) {
      const wf = p.workflow_id;
      if (wf) wfIdSet.add(wf);
    }
    const wfIds = [...wfIdSet];
    const wfNames = new Map<string, string>();
    if (wfIds.length > 0) {
      const wfRows = await db
        .select({ id: workflows.id, name: workflows.name })
        .from(workflows)
        .where(inArray(workflows.id, wfIds));
      for (const w of wfRows) wfNames.set(w.id, w.name);
    }

    const executions: DashboardExecutionResult[] = [];
    for (const p of recent) {
      const workflow_id = p.workflow_id ?? null;
      executions.push({
        id: p.id,
        node_id: p.node_id ?? "",
        node_type: p.node_type ?? "",
        workflow_id,
        workflow_name: workflow_id ? (wfNames.get(workflow_id) ?? null) : null,
        provider: p.provider ?? "",
        model: p.model ?? "",
        cost: p.cost ?? null,
        input_tokens: p.input_tokens ?? null,
        output_tokens: p.output_tokens ?? null,
        total_tokens: p.total_tokens ?? null,
        duration: p.duration ?? null,
        status: p.status ?? "",
        created_at: p.created_at ?? null,
        capability: p.capability ?? null,
        asset_ids: Array.isArray(p.asset_ids) ? p.asset_ids : []
      });
    }

    return {
      window: { start: startIso, end: endIso, days },
      providers,
      daily,
      models,
      stats: {
        total_cost,
        call_count,
        failed_count,
        avg_per_call: call_count > 0 ? total_cost / call_count : 0,
        top_model: models[0] ?? null,
        prior_total_cost,
        delta_fraction,
        running_count,
        interrupted_count
      },
      executions
    };
  }
}
