/**
 * The durable generation records of the store port on the daemon's generic
 * row operations (sidecar.md 3.4 and 4.4). Each method follows the daemon
 * mapping that its TSDoc on the port names. TypeScript owns every state
 * (rule R7): a lease claim is a read, a check here and a `rows.patch` whose
 * `expect` holds every column the check read, so of two racing workers one
 * gets `conflict`. An output or attachment write is a `rows.batch` whose
 * `check` fences it by the attempt lease.
 */
import type {
  DueGenerationAttempt,
  GenerationAttachmentRecord,
  GenerationAttemptRecord,
  GenerationLeaseFence,
  GenerationOutputRecord,
  GenerationRecord,
  ProcessingContextModelInterfaces,
  WriteRefusal
} from "@nodetool-ai/runtime-core";

import {
  after,
  atOrBefore,
  before,
  eq,
  expectOf,
  isNull,
  oneOf,
  refusable,
  refused,
  type BatchOp,
  type Filter,
  type GenericRows,
  type OrderKey,
  type RowKind,
  type Visit
} from "./rows.js";
import {
  codeOf,
  defined,
  integer,
  numberOrNull,
  recordOrNull,
  stringsOrNull,
  text,
  textOrNull,
  type Row
} from "./wire.js";

/**
 * How long a freshly accepted generation belongs to the caller that accepted
 * it before recovery may claim it: `ACCEPTED_RECOVERY_GRACE_MS` of the models.
 */
export const ACCEPTED_RECOVERY_GRACE_MS = 60_000;

/** The statuses of an open generation, which a lease claim accepts. */
const OPEN_STATUSES = new Set([
  "pending",
  "accepted",
  "submitting",
  "submitted",
  "submission_unknown",
  "recovering",
  "running",
  "needs_attention"
]);

/** The statuses whose generation a cancellation request still reaches. */
const CANCELLABLE_STATUSES = new Set([
  "pending",
  "accepted",
  "submitting",
  "submitted",
  "submission_unknown",
  "recovering",
  "running"
]);

const SETTLEABLE_ATTACHMENTS = new Set(["pending", "ready", "retrying"]);
const OPEN_SUBMISSIONS = ["accepted", "submitting", "submitted", "submission_unknown"];
const UNFINISHED_PROVIDER_STATUSES = ["unknown", "queued", "running"];
const SETTLED_STATUSES = ["completed", "failed", "cancelled", "interrupted"];
/** The most attempts one due query answers, as the Drizzle side clamps it. */
const MAX_DUE_ATTEMPTS = 500;
/** The most request ids `listGenerationsByRequestIds` reads. */
const MAX_REQUEST_IDS = 200;

/** The columns a generation lease claim reads, and so expects unchanged. */
const GENERATION_CLAIM_COLUMNS = [
  "lifecycle_owner",
  "lease_owner",
  "lease_expires_at",
  "lease_version",
  "status",
  "output_status",
  "provider_status"
];
const ATTEMPT_CLAIM_COLUMNS = ["lease_owner", "lease_expires_at", "lease_version"];
/** The columns of a generation record without `parameters`, which can be large. */
const GENERATION_COLUMNS = [
  "user_id",
  "provider",
  "model",
  "node_id",
  "capability",
  "workflow_id",
  "project_id",
  "document_id",
  "surface",
  "thread_id",
  "tool_call_id",
  "request_id",
  "job_id",
  "metadata",
  "status",
  "error",
  "asset_ids",
  "provider_request_id",
  "idempotency_key",
  "input_fingerprint",
  "lifecycle_owner",
  "submission_status",
  "provider_status",
  "output_status",
  "attachment_status",
  "accepted_at",
  "lease_owner",
  "lease_expires_at",
  "lease_version",
  "next_check_at",
  "cancel_requested_at",
  "created_at",
  "completed_at",
  "node_type",
  "cost",
  "currency",
  "billing_unit",
  "quantity",
  "unit_price",
  "duration",
  "started_at",
  "reconciled_at",
  "reconcile_attempts",
  "preset_ids",
  "preset_warnings"
];

export function generationRecord(row: Row, includeParameters = false): GenerationRecord {
  const record: GenerationRecord = {
    id: text(row, "id"),
    user_id: text(row, "user_id"),
    provider: text(row, "provider"),
    model: text(row, "model"),
    node_id: text(row, "node_id"),
    capability: textOrNull(row, "capability"),
    workflow_id: textOrNull(row, "workflow_id"),
    project_id: textOrNull(row, "project_id"),
    document_id: textOrNull(row, "document_id"),
    surface: textOrNull(row, "surface"),
    thread_id: textOrNull(row, "thread_id"),
    tool_call_id: textOrNull(row, "tool_call_id"),
    request_id: textOrNull(row, "request_id"),
    job_id: textOrNull(row, "job_id"),
    metadata: recordOrNull(row, "metadata"),
    status: text(row, "status"),
    error: textOrNull(row, "error"),
    asset_ids: stringsOrNull(row, "asset_ids"),
    provider_request_id: textOrNull(row, "provider_request_id"),
    idempotency_key: textOrNull(row, "idempotency_key"),
    input_fingerprint: textOrNull(row, "input_fingerprint"),
    lifecycle_owner: text(row, "lifecycle_owner"),
    submission_status: text(row, "submission_status"),
    provider_status: text(row, "provider_status"),
    output_status: text(row, "output_status"),
    attachment_status: text(row, "attachment_status"),
    accepted_at: textOrNull(row, "accepted_at"),
    lease_owner: textOrNull(row, "lease_owner"),
    lease_expires_at: textOrNull(row, "lease_expires_at"),
    lease_version: integer(row, "lease_version"),
    next_check_at: textOrNull(row, "next_check_at"),
    cancel_requested_at: textOrNull(row, "cancel_requested_at"),
    created_at: textOrNull(row, "created_at"),
    completed_at: textOrNull(row, "completed_at"),
    node_type: text(row, "node_type"),
    cost: numberOrNull(row, "cost"),
    currency: textOrNull(row, "currency"),
    billing_unit: textOrNull(row, "billing_unit"),
    quantity: numberOrNull(row, "quantity"),
    unit_price: numberOrNull(row, "unit_price"),
    duration: numberOrNull(row, "duration"),
    started_at: textOrNull(row, "started_at"),
    reconciled_at: textOrNull(row, "reconciled_at"),
    reconcile_attempts: integer(row, "reconcile_attempts"),
    preset_ids: stringsOrNull(row, "preset_ids"),
    preset_warnings: stringsOrNull(row, "preset_warnings")
  };
  if (includeParameters) record.parameters = recordOrNull(row, "parameters");
  return record;
}

export function attemptRecord(row: Row): GenerationAttemptRecord {
  return {
    id: text(row, "id"),
    generation_id: text(row, "generation_id"),
    attempt_number: integer(row, "attempt_number"),
    provider: text(row, "provider"),
    provider_account_ref: textOrNull(row, "provider_account_ref"),
    provider_request_id: textOrNull(row, "provider_request_id"),
    provider_execution_id: textOrNull(row, "provider_execution_id"),
    gateway_request_id: textOrNull(row, "gateway_request_id"),
    endpoint: textOrNull(row, "endpoint"),
    input_fingerprint: textOrNull(row, "input_fingerprint"),
    submission_status: text(row, "submission_status"),
    provider_status: text(row, "provider_status"),
    raw_result_ref: textOrNull(row, "raw_result_ref"),
    lease_owner: textOrNull(row, "lease_owner"),
    lease_expires_at: textOrNull(row, "lease_expires_at"),
    lease_version: integer(row, "lease_version"),
    next_check_at: textOrNull(row, "next_check_at"),
    check_attempts: integer(row, "check_attempts"),
    last_error: textOrNull(row, "last_error"),
    cancel_requested_at: textOrNull(row, "cancel_requested_at"),
    created_at: text(row, "created_at"),
    updated_at: text(row, "updated_at")
  };
}

export function outputRecord(row: Row): GenerationOutputRecord {
  const staged = recordOrNull(row, "pending_import");
  return {
    id: text(row, "id"),
    generation_id: text(row, "generation_id"),
    attempt_id: text(row, "attempt_id"),
    output_key: text(row, "output_key"),
    output_index: integer(row, "output_index"),
    output_type: text(row, "output_type"),
    provider_ref: textOrNull(row, "provider_ref"),
    raw_result: recordOrNull(row, "raw_result"),
    storage_key: textOrNull(row, "storage_key"),
    asset_id: textOrNull(row, "asset_id"),
    pending_import: staged ? { handle: text(staged, "handle"), assetId: text(staged, "assetId") } : null,
    status: text(row, "status"),
    error: textOrNull(row, "error"),
    created_at: text(row, "created_at"),
    updated_at: text(row, "updated_at")
  };
}

export function attachmentRecord(row: Row): GenerationAttachmentRecord {
  return {
    id: text(row, "id"),
    generation_id: text(row, "generation_id"),
    output_id: text(row, "output_id"),
    target_type: text(row, "target_type"),
    target_id: text(row, "target_id"),
    status: text(row, "status"),
    selected: row.selected === true || row.selected === 1,
    error: textOrNull(row, "error"),
    created_at: text(row, "created_at"),
    updated_at: text(row, "updated_at")
  };
}

/** A lease that no worker holds at `now`: free, or expired at or before it. ISO text compares as SQLite compares it. */
function leaseFree(row: Row, now: string): boolean {
  const expires = textOrNull(row, "lease_expires_at");
  return textOrNull(row, "lease_owner") === null || (expires !== null && expires <= now);
}

/** The lease claim rule of `claimGenerationLease`. */
function generationClaimable(row: Row, now: string): boolean {
  if (text(row, "lifecycle_owner") !== "durable" || !leaseFree(row, now)) return false;
  const status = text(row, "status");
  if (OPEN_STATUSES.has(status)) return true;
  return (
    (status === "completed" || status === "cancelled") &&
    (text(row, "output_status") !== "ready" || text(row, "provider_status") !== "succeeded")
  );
}

/** The `check` of a batch that fences a write by the attempt lease. */
function leaseCheck(fence: GenerationLeaseFence): BatchOp {
  return {
    op: "check",
    kind: "generation_attempt",
    id: fence.attemptId,
    expect: { lease_owner: fence.workerId, lease_version: fence.leaseVersion }
  };
}

/** Due attempts in the order of the Drizzle query: no check first, then by check, creation and id. */
function dueOrder(a: Row, b: Row): number {
  const keys: Array<[string | null, string | null]> = [
    [textOrNull(a, "next_check_at"), textOrNull(b, "next_check_at")],
    [textOrNull(a, "created_at"), textOrNull(b, "created_at")],
    [text(a, "id"), text(b, "id")]
  ];
  for (const [left, right] of keys) {
    if (left === right) continue;
    if (left === null) return -1;
    if (right === null) return 1;
    return left < right ? -1 : 1;
  }
  return 0;
}

const DUE_ORDER: OrderKey[] = [{ column: "next_check_at" }, { column: "created_at" }];

type GenerationMethods = Pick<
  ProcessingContextModelInterfaces,
  | "acceptGeneration"
  | "getGeneration"
  | "listGenerations"
  | "claimGenerationLease"
  | "renewGenerationLease"
  | "bindGenerationRequest"
  | "transitionGeneration"
  | "settleGenerationAttachments"
  | "getGenerationAttempt"
  | "claimAttemptLease"
  | "renewAttemptLease"
  | "bindAttemptRequest"
  | "transitionAttempt"
  | "listDueGenerationAttempts"
  | "recordGenerationOutput"
  | "listGenerationOutputs"
  | "saveGenerationOutput"
  | "confirmGenerationOutput"
  | "trackGenerationAttachment"
  | "transitionGenerationAttachment"
  | "listGenerationAttachments"
  | "recordGenerationAttempt"
  | "createGenerationRecord"
  | "updateGenerationRecord"
  | "listGenerationsByRequestIds"
  | "requestGenerationCancellation"
  | "listGenerationsToReconcile"
  | "listInterruptedGenerations"
>;

const STATUS_CURSOR_PREFIX = "st:";

/**
 * Derive the public lifecycle status of a generation row, matching
 * `Prediction.listGenerations` in `packages/models/src/prediction.ts`.
 */
export function publicGenerationStatus(row: Row): string {
  const status = text(row, "status");
  if (status === "interrupted") return "interrupted";
  if (text(row, "lifecycle_owner") !== "durable") return status;
  const outputStatus = text(row, "output_status");
  const providerStatus = text(row, "provider_status");
  const attachmentStatus = text(row, "attachment_status");
  const submissionStatus = text(row, "submission_status");
  if (
    outputStatus === "ready" &&
    (providerStatus === "failed" || providerStatus === "cancelled" || status === "failed")
  ) {
    return "needs_attention";
  }
  if (providerStatus === "succeeded" && outputStatus === "ready") return "completed";
  if (providerStatus === "cancelled") return "cancelled";
  if (status === "cancelled") return providerStatus === "succeeded" ? "recovering" : "cancelled";
  if (status === "failed" || providerStatus === "failed") return "failed";
  if (
    outputStatus === "unavailable" ||
    outputStatus === "retrying" ||
    (attachmentStatus === "retrying" && outputStatus === "pending") ||
    submissionStatus === "submission_unknown"
  ) {
    return "needs_attention";
  }
  if (status === "needs_attention") return "needs_attention";
  if (status === "recovering") return "recovering";
  if (status === "completed" || providerStatus === "succeeded") return "recovering";
  if (providerStatus === "running" || providerStatus === "queued" || submissionStatus === "submitted") return "running";
  if (textOrNull(row, "cancel_requested_at") !== null) return "running";
  return "pending";
}

function parseStatusCursor(cursor: string | undefined): { createdAt: string | null; id: string } | null {
  if (!cursor || !cursor.startsWith(STATUS_CURSOR_PREFIX)) return null;
  const rest = cursor.slice(STATUS_CURSOR_PREFIX.length);
  if (rest.startsWith("null|")) {
    const id = rest.slice("null|".length);
    return id ? { createdAt: null, id } : null;
  }
  const sep = rest.lastIndexOf("|");
  if (sep <= 0 || sep >= rest.length - 1) return null;
  return { createdAt: rest.slice(0, sep), id: rest.slice(sep + 1) };
}

function formatStatusCursor(row: Row): string {
  const createdAt = textOrNull(row, "created_at");
  const id = text(row, "id");
  return createdAt === null ? `${STATUS_CURSOR_PREFIX}null|${id}` : `${STATUS_CURSOR_PREFIX}${createdAt}|${id}`;
}

export function generationMethods(
  rows: GenericRows,
  ownerId: string,
  newId: () => string,
  clock: () => Date
): GenerationMethods {
  const nowIso = (): string => clock().toISOString();
  const byId = (kind: RowKind, id: string): Promise<Row | null> =>
    id ? rows.first(kind, [eq("id", id)]) : Promise.resolve(null);
  const firstAttempt = (generationId: string): Promise<Row | null> =>
    rows.first("generation_attempt", [eq("generation_id", generationId), eq("attempt_number", 1)]);
  const putFirstAttempt = async (generationId: string, attempt: Row): Promise<Row> => {
    try {
      return await rows.put("generation_attempt", { ...attempt, generation_id: generationId });
    } catch (error) {
      if (codeOf(error) !== "conflict") throw error;
      const raced = await firstAttempt(generationId);
      if (!raced) throw error;
      return raced;
    }
  };
  /**
   * Writes `set` under the fence of `expect`. An empty `set` writes nothing,
   * so it reads the row and checks the fence here.
   */
  const fencedPatch = async (kind: RowKind, id: string, set: Row, expect: Row) => {
    if (Object.keys(set).length > 0) return refusable(() => rows.patch(kind, id, set, expect));
    const current = await byId(kind, id);
    if (!current) return refused("not_found");
    const held = Object.entries(expect).every(([column, value]) => (current[column] ?? null) === value);
    return held ? { ok: true as const, value: current } : refused("conflict");
  };

  /**
   * The answer to a confirm of a ready output: ok for the same asset while
   * `fence` still holds the attempt lease, so a stale worker is fenced out.
   */
  const replayedConfirm = async (
    id: string,
    assetId: string,
    fence: GenerationLeaseFence
  ): Promise<{ ok: true; row: GenerationOutputRecord } | WriteRefusal> => {
    const held = await refusable(() =>
      rows.batch([leaseCheck(fence), { op: "check", kind: "generation_output", id, expect: { status: "ready", asset_id: assetId } }])
    );
    if (!held.ok) return refused("conflict");
    const row = held.value[1];
    return row ? { ok: true, row: outputRecord(row) } : refused("not_found");
  };

  return {
    async acceptGeneration({ input }) {
      if (!input.idempotency_key || !input.input_fingerprint) {
        throw new Error("Durable generation acceptance requires idempotency_key and input_fingerprint");
      }
      const accepted = clock();
      const now = accepted.toISOString();
      const firstCheck = new Date(accepted.getTime() + ACCEPTED_RECOVERY_GRACE_MS).toISOString();
      const attempt = defined({
        attempt_number: 1,
        provider: input.provider,
        provider_account_ref: input.provider_account_ref ?? null,
        endpoint: input.endpoint ?? null,
        callback_token_hash: input.callback_token_hash ?? null,
        callback_token_ciphertext: input.callback_token_ciphertext ?? null,
        decoder_version: input.decoder_version ?? null,
        input_fingerprint: input.input_fingerprint,
        submission_idempotency_key: input.idempotency_key,
        request_payload: input.request_payload ?? null,
        next_check_at: firstCheck,
        created_at: now,
        updated_at: now
      });
      const existing = async (): Promise<{ generation: Row; attempt: Row } | null> => {
        const generation = await rows.first("prediction", [eq("idempotency_key", input.idempotency_key)]);
        if (!generation) return null;
        if (text(generation, "input_fingerprint") !== input.input_fingerprint) {
          throw new Error(`Idempotency key ${input.idempotency_key} was already used with different input`);
        }
        const found = await firstAttempt(text(generation, "id"));
        return { generation, attempt: found ?? (await putFirstAttempt(text(generation, "id"), { ...attempt, id: newId() })) };
      };
      const prior = await existing();
      if (prior) {
        return { created: false, generation: generationRecord(prior.generation), attempt: attemptRecord(prior.attempt) };
      }
      const id = input.id ?? newId();
      const generation = defined({
        id,
        user_id: ownerId,
        provider: input.provider,
        model: input.model,
        node_id: input.node_id ?? "",
        node_type: input.node_type ?? "",
        capability: input.capability ?? null,
        workflow_id: input.workflow_id ?? null,
        project_id: input.project_id ?? null,
        document_id: input.document_id ?? null,
        surface: input.surface ?? null,
        thread_id: input.thread_id ?? null,
        tool_call_id: input.tool_call_id ?? null,
        request_id: input.request_id ?? null,
        job_id: input.job_id ?? null,
        parameters: input.parameters ?? null,
        metadata: input.metadata ?? null,
        status: "pending",
        lifecycle_owner: "durable",
        submission_status: "accepted",
        provider_status: "unknown",
        output_status: "pending",
        attachment_status: "pending",
        idempotency_key: input.idempotency_key,
        input_fingerprint: input.input_fingerprint,
        accepted_at: now,
        created_at: now,
        next_check_at: firstCheck,
        attempt_count: 0,
        lease_version: 0
      });
      try {
        const [stored, storedAttempt] = await rows.batch([
          { op: "put", kind: "prediction", row: generation },
          { op: "put", kind: "generation_attempt", row: { ...attempt, id: newId(), generation_id: id } }
        ]);
        if (!stored || !storedAttempt) throw new Error("Durable generation acceptance was not persisted");
        return { created: true, generation: generationRecord(stored), attempt: attemptRecord(storedAttempt) };
      } catch (error) {
        // A racing accept won the unique index on (user_id, idempotency_key).
        if (codeOf(error) !== "conflict") throw error;
        const raced = await existing();
        if (!raced) throw error;
        return { created: false, generation: generationRecord(raced.generation), attempt: attemptRecord(raced.attempt) };
      }
    },

    async getGeneration({ id, includeParameters }) {
      const row = id ? await rows.first("prediction", [eq("id", id)], includeParameters ? undefined : GENERATION_COLUMNS) : null;
      return row ? generationRecord(row, includeParameters) : null;
    },

    async listGenerations({ status, provider, capability, threadId, jobId, since, limit = 50, cursor }) {
      const where: Filter[] = [];
      if (provider) where.push(eq("provider", provider));
      if (capability) where.push(eq("capability", capability));
      if (threadId) where.push(eq("thread_id", threadId));
      if (jobId) where.push(eq("job_id", jobId));
      // W3-20: `since` is inclusive (`created_at >= since`, matching Drizzle Prediction.list).
      // `rows.list` only offers strict `>`, so push a sound strict lower bound for index seek
      // and enforce `created_at >= since` while scanning newest-first.
      if (since) {
        const last = since.charCodeAt(since.length - 1);
        const lowerBound =
          last > 1 && last < 0x80
            ? since.slice(0, -1) + String.fromCharCode(last - 1)
            : since.slice(0, -1);
        if (lowerBound.length > 0) {
          where.push(after("created_at", lowerBound));
        }
      }
      const bounded = Math.min(Math.max(1, Math.trunc(limit)), 500);
      if (!status && !since) {
        const result = await rows.page(
          "prediction",
          where,
          [{ column: "created_at", direction: "desc" }],
          bounded,
          cursor ?? null,
          GENERATION_COLUMNS
        );
        return {
          generations: result.rows.map((row) => generationRecord(row, false)),
          next: result.next
        };
      }

      // W2P2-NEW1 / F2 / W3-20: Filter on derived public lifecycle status and/or inclusive `since`
      // BEFORE applying limit/pagination. SQLite orders `created_at DESC, id DESC` with NULL last.
      // For a dated anchor, Phase 1 index-seeks `created_at <= anchor.createdAt` (via `atOrBefore`)
      // instead of rescanning from offset 0, and Phase 2 scans `created_at IS NULL` only if Phase 1
      // exhausted dated rows before filling the page + lookahead (and `!since`).
      const anchor = parseStatusCursor(cursor);
      const scanPageSize = Math.min(1000, Math.max(bounded * 2, 50));
      const kept: Row[] = [];
      let hasMore = false;

      const scanPhase = async (
        phaseWhere: Filter[],
        initialCursor: string | null,
        skipRow: (row: Row) => boolean
      ): Promise<void> => {
        let pageCursor = initialCursor;
        do {
          const result = await rows.page(
            "prediction",
            phaseWhere,
            [{ column: "created_at", direction: "desc" }],
            scanPageSize,
            pageCursor,
            GENERATION_COLUMNS
          );
          for (const row of result.rows) {
            if (since) {
              const created = textOrNull(row, "created_at");
              if (created === null || created < since) return;
            }
            if (skipRow(row)) continue;
            if (status && publicGenerationStatus(row) !== status) continue;
            if (kept.length < bounded) {
              kept.push(row);
            } else {
              hasMore = true;
              return;
            }
          }
          pageCursor = result.next;
        } while (pageCursor);
      };

      if (!anchor) {
        await scanPhase(where, cursor ?? null, () => false);
      } else if (anchor.createdAt === null) {
        if (!since) {
          await scanPhase(
            [...where, isNull("created_at")],
            null,
            (row) => textOrNull(row, "created_at") !== null || text(row, "id") >= anchor.id
          );
        }
      } else {
        const anchorCreatedAt = anchor.createdAt;
        await scanPhase(
          [...where, atOrBefore("created_at", anchorCreatedAt)],
          null,
          (row) => {
            const created = textOrNull(row, "created_at");
            return created === null || created > anchorCreatedAt || (created === anchorCreatedAt && text(row, "id") >= anchor.id);
          }
        );
        if (!hasMore && !since) {
          await scanPhase(
            [...where, isNull("created_at")],
            null,
            (row) => textOrNull(row, "created_at") !== null
          );
        }
      }

      const lastKept = kept.at(-1);
      return {
        generations: kept.map((row) => generationRecord(row, false)),
        next: hasMore && lastKept ? formatStatusCursor(lastKept) : null
      };
    },

    async claimGenerationLease({ id, workerId, now, expiresAt }) {
      const row = await byId("prediction", id);
      if (!row) return refused("not_found");
      if (!generationClaimable(row, now)) return refused("conflict");
      const set = { lease_owner: workerId, lease_expires_at: expiresAt, lease_version: integer(row, "lease_version") + 1 };
      const written = await refusable(() => rows.patch("prediction", id, set, expectOf(row, GENERATION_CLAIM_COLUMNS)));
      return written.ok ? { ok: true, row: generationRecord(written.value) } : written;
    },

    async renewGenerationLease({ id, workerId, leaseVersion, expiresAt }) {
      const expect = { lifecycle_owner: "durable", lease_owner: workerId, lease_version: leaseVersion };
      const written = await refusable(() => rows.patch("prediction", id, { lease_expires_at: expiresAt }, expect));
      return written.ok ? { ok: true } : written;
    },

    async bindGenerationRequest({ id, workerId, leaseVersion, providerRequestId }) {
      const expect = { lifecycle_owner: "durable", lease_owner: workerId, lease_version: leaseVersion, provider_request_id: null };
      const set = { provider_request_id: providerRequestId, submission_status: "submitted", provider_status: "queued" };
      const written = await refusable(() => rows.patch("prediction", id, set, expect));
      return written.ok ? { ok: true } : written;
    },

    async transitionGeneration({ id, workerId, leaseVersion, set }) {
      const expect = { lifecycle_owner: "durable", lease_owner: workerId, lease_version: leaseVersion };
      const written = await fencedPatch("prediction", id, defined({ ...set }), expect);
      return written.ok ? { ok: true, row: generationRecord(written.value) } : written;
    },

    async settleGenerationAttachments({ id, status }) {
      const row = await byId("prediction", id);
      if (!row) return refused("not_found");
      const current = text(row, "attachment_status");
      if (text(row, "lifecycle_owner") !== "durable" || !SETTLEABLE_ATTACHMENTS.has(current)) return refused("conflict");
      const expect = { lifecycle_owner: "durable", attachment_status: current };
      const written = await refusable(() => rows.patch("prediction", id, { attachment_status: status, next_check_at: null }, expect));
      return written.ok ? { ok: true } : written;
    },

    async getGenerationAttempt({ id }) {
      const row = await byId("generation_attempt", id);
      return row ? attemptRecord(row) : null;
    },

    async claimAttemptLease({ id, workerId, now, expiresAt }) {
      const row = await byId("generation_attempt", id);
      if (!row) return refused("not_found");
      if (!leaseFree(row, now)) return refused("conflict");
      const set = {
        lease_owner: workerId,
        lease_expires_at: expiresAt,
        lease_version: integer(row, "lease_version") + 1,
        updated_at: now
      };
      const written = await refusable(() => rows.patch("generation_attempt", id, set, expectOf(row, ATTEMPT_CLAIM_COLUMNS)));
      return written.ok ? { ok: true, row: attemptRecord(written.value) } : written;
    },

    async renewAttemptLease({ id, workerId, leaseVersion, expiresAt }) {
      const expect = { lease_owner: workerId, lease_version: leaseVersion };
      const written = await refusable(() =>
        rows.patch("generation_attempt", id, { lease_expires_at: expiresAt, updated_at: nowIso() }, expect)
      );
      return written.ok ? { ok: true } : written;
    },

    async bindAttemptRequest({ id, workerId, leaseVersion, providerRequestId }) {
      const expect = { lease_owner: workerId, lease_version: leaseVersion, provider_request_id: null };
      const set = {
        provider_request_id: providerRequestId,
        submission_status: "submitted",
        provider_status: "queued",
        updated_at: nowIso()
      };
      const written = await refusable(() => rows.patch("generation_attempt", id, set, expect));
      return written.ok ? { ok: true } : written;
    },

    async transitionAttempt({ id, workerId, leaseVersion, set }) {
      const expect = { lease_owner: workerId, lease_version: leaseVersion };
      const written = await refusable(() =>
        rows.patch("generation_attempt", id, defined({ ...set, updated_at: nowIso() }), expect)
      );
      return written.ok ? { ok: true, row: attemptRecord(written.value) } : written;
    },

    async listDueGenerationAttempts({ now, limit }) {
      const cap = Math.max(1, Math.min(limit, MAX_DUE_ATTEMPTS));
      const open = [eq("provider", "fal_ai"), oneOf("submission_status", OPEN_SUBMISSIONS)];
      // The filters join with AND, so the due rule splits in two lists.
      // Unfinished attempts are due with no check or a check at or before
      // `now`. Their order puts no check first, so the first later check
      // ends the list.
      const unfinished = await rows.collect(
        "generation_attempt",
        [...open, oneOf("provider_status", UNFINISHED_PROVIDER_STATUSES)],
        DUE_ORDER,
        (row): Visit => {
          const check = textOrNull(row, "next_check_at");
          if (check !== null && check > now) return "stop";
          return leaseFree(row, now) ? "take" : "skip";
        },
        cap
      );
      // A succeeded attempt is due only with a check at or before `now`,
      // so the attempts of finished generations stay out of the list.
      const succeeded = await rows.collect(
        "generation_attempt",
        [...open, eq("provider_status", "succeeded"), atOrBefore("next_check_at", now)],
        DUE_ORDER,
        (row): Visit => (leaseFree(row, now) ? "take" : "skip"),
        cap
      );
      return [...unfinished, ...succeeded]
        .sort(dueOrder)
        .slice(0, cap)
        .map((row): DueGenerationAttempt => ({ ...attemptRecord(row), user_id: ownerId }));
    },

    async recordGenerationOutput({ generationId, attemptId, outputKey, outputIndex, outputType, providerRef, rawResult }) {
      const index = outputIndex ?? 0;
      const identity = [eq("generation_id", generationId), eq("attempt_id", attemptId), eq("output_key", outputKey), eq("output_index", index)];
      const found = await rows.first("generation_output", identity);
      if (found) return outputRecord(found);
      const now = nowIso();
      const row = {
        id: newId(),
        generation_id: generationId,
        attempt_id: attemptId,
        output_key: outputKey,
        output_index: index,
        output_type: outputType ?? "media",
        provider_ref: providerRef ?? null,
        raw_result: rawResult ?? null,
        status: "pending",
        created_at: now,
        updated_at: now
      };
      try {
        return outputRecord(await rows.put("generation_output", row));
      } catch (error) {
        const code = codeOf(error);
        if (code === "validation") throw new Error("Output attempt does not belong to generation", { cause: error });
        if (code === "not_found") throw new Error(`Generation not found: ${generationId}`, { cause: error });
        if (code !== "conflict") throw error;
        // A racing record won the identity index.
        const raced = await rows.first("generation_output", identity);
        if (!raced) throw error;
        return outputRecord(raced);
      }
    },

    async listGenerationOutputs({ attemptId }) {
      const found = await rows.collect("generation_output", [eq("attempt_id", attemptId)], [{ column: "output_index" }], () => "take");
      return found.map(outputRecord);
    },

    async saveGenerationOutput({ id, state, fence }) {
      const output = await byId("generation_output", id);
      if (!output) return refused("not_found");
      if (text(output, "attempt_id") !== fence.attemptId) return refused("conflict");
      const status = text(output, "status");
      // A committed asset is terminal for its output: a stale worker must not
      // move it back to saving or retrying.
      if (status === "ready" && state.status !== "ready") return refused("conflict");
      const written = await refusable(() =>
        rows.batch([
          leaseCheck(fence),
          { op: "patch", kind: "generation_output", id, expect: { status }, set: defined({ ...state, updated_at: nowIso() }) }
        ])
      );
      if (!written.ok) return written;
      const row = written.value[1];
      return row ? { ok: true, row: outputRecord(row) } : refused("not_found");
    },

    async confirmGenerationOutput({ id, assetId, storageKey, fence }) {
      const output = await byId("generation_output", id);
      if (!output) return refused("not_found");
      if (text(output, "attempt_id") !== fence.attemptId) return refused("conflict");
      const status = text(output, "status");
      if (status === "ready") return replayedConfirm(id, assetId, fence);
      const staged = recordOrNull(output, "pending_import");
      if (staged && text(staged, "assetId") !== assetId) return refused("conflict");
      const set = defined({
        status: "ready",
        asset_id: assetId,
        error: null,
        pending_import: null,
        storage_key: storageKey,
        updated_at: nowIso()
      });
      // `expect` cannot compare the JSON column pending_import. Each daemon
      // write of the output adds 1 to row_version, so an unchanged
      // row_version stands for an unchanged pending import, also after a
      // write in the same millisecond.
      const expect = { status, row_version: integer(output, "row_version") };
      const written = await refusable(() =>
        rows.batch([leaseCheck(fence), { op: "patch", kind: "generation_output", id, expect, set }])
      );
      if (written.ok) {
        const row = written.value[1];
        return row ? { ok: true, row: outputRecord(row) } : refused("not_found");
      }
      if (written.error !== "conflict") return written;
      // A racing confirm of the same asset is a replay.
      const current = await byId("generation_output", id);
      return current && text(current, "status") === "ready" ? replayedConfirm(id, assetId, fence) : written;
    },

    async trackGenerationAttachment({ generationId, outputId, targetType, targetId, selected }) {
      const identity = [eq("generation_id", generationId), eq("output_id", outputId), eq("target_type", targetType), eq("target_id", targetId)];
      const found = await rows.first("generation_attachment", identity);
      if (found) return attachmentRecord(found);
      const now = nowIso();
      const row = {
        id: newId(),
        generation_id: generationId,
        output_id: outputId,
        target_type: targetType,
        target_id: targetId,
        status: "pending",
        selected: selected ?? false,
        created_at: now,
        updated_at: now
      };
      try {
        return attachmentRecord(await rows.put("generation_attachment", row));
      } catch (error) {
        const code = codeOf(error);
        if (code === "validation") throw new Error("Attachment output does not belong to generation", { cause: error });
        if (code === "not_found") throw new Error(`Generation not found: ${generationId}`, { cause: error });
        if (code !== "conflict") throw error;
        const raced = await rows.first("generation_attachment", identity);
        if (!raced) throw error;
        return attachmentRecord(raced);
      }
    },

    async transitionGenerationAttachment({ id, change, fence }) {
      const attachment = await byId("generation_attachment", id);
      if (!attachment) return refused("not_found");
      if (fence === null) {
        const written = await refusable(() =>
          rows.patch("generation_attachment", id, defined({ ...change, updated_at: nowIso() }))
        );
        return written.ok ? { ok: true, row: attachmentRecord(written.value) } : written;
      }
      const output = await byId("generation_output", text(attachment, "output_id"));
      if (!output || text(output, "attempt_id") !== fence.attemptId) return refused("conflict");
      const written = await refusable(() =>
        rows.batch([
          leaseCheck(fence),
          { op: "patch", kind: "generation_attachment", id, set: defined({ ...change, updated_at: nowIso() }) }
        ])
      );
      if (!written.ok) return written;
      const row = written.value[1];
      return row ? { ok: true, row: attachmentRecord(row) } : refused("not_found");
    },

    async listGenerationAttachments({ targetType, targetId }) {
      const found = await rows.collect(
        "generation_attachment",
        [eq("target_type", targetType), eq("target_id", targetId)],
        [{ column: "created_at" }],
        () => "take"
      );
      return found.map(attachmentRecord);
    },

    async recordGenerationAttempt({ generationId, provider }) {
      const found = await firstAttempt(generationId);
      if (found) return attemptRecord(found);
      if (!(await byId("prediction", generationId))) throw new Error(`Generation not found: ${generationId}`);
      const now = nowIso();
      return attemptRecord(
        await putFirstAttempt(generationId, {
          id: newId(),
          attempt_number: 1,
          provider,
          submission_status: "submitted",
          provider_status: "succeeded",
          next_check_at: null,
          created_at: now,
          updated_at: now
        })
      );
    },

    async createGenerationRecord({ row }) {
      const stored = defined({ ...row, id: row.id ?? newId(), user_id: ownerId, lifecycle_owner: "legacy", created_at: nowIso() });
      const written = await refusable(() => rows.put("prediction", stored));
      return written.ok ? { ok: true, row: generationRecord(written.value) } : written;
    },

    async updateGenerationRecord({ id, set, expect }) {
      const written = await fencedPatch("prediction", id, defined({ ...set }), defined({ ...expect }));
      return written.ok ? { ok: true, row: generationRecord(written.value) } : written;
    },

    async listGenerationsByRequestIds({ requestIds, includeParameters }) {
      const ids = [...new Set(requestIds)].slice(0, MAX_REQUEST_IDS);
      if (ids.length === 0) return [];
      const found = await rows.collect("prediction", [oneOf("request_id", ids)], [{ column: "created_at", direction: "desc" }], () => "take");
      return found.map((row) => generationRecord(row, includeParameters));
    },

    async requestGenerationCancellation({ id, now }) {
      const row = await byId("prediction", id);
      if (!row) return refused("not_found");
      const status = text(row, "status");
      if (text(row, "lifecycle_owner") !== "durable" || !CANCELLABLE_STATUSES.has(status)) return refused("conflict");
      const written = await refusable(() =>
        rows.patch("prediction", id, { cancel_requested_at: now }, { lifecycle_owner: "durable", status })
      );
      return written.ok ? { ok: true } : written;
    },

    async listGenerationsToReconcile({ maxAttempts, limit }) {
      // `provider_request_id > ""` is the text filter for a set request id.
      const where = [
        isNull("reconciled_at"),
        oneOf("status", SETTLED_STATUSES),
        before("reconcile_attempts", maxAttempts),
        after("provider_request_id", "")
      ];
      const found = await rows.collect(
        "prediction",
        where,
        [{ column: "created_at" }],
        (row): Visit => (textOrNull(row, "provider_request_id") ? "take" : "skip"),
        Math.max(1, limit)
      );
      return found.map((row) => generationRecord(row));
    },

    async listInterruptedGenerations({ startedBefore, limit }) {
      const found = await rows.collect(
        "prediction",
        [eq("status", "running"), before("started_at", startedBefore)],
        [{ column: "started_at" }],
        (row): Visit => (text(row, "lifecycle_owner") === "durable" ? "skip" : "take"),
        Math.max(1, limit)
      );
      return found.map((row) => generationRecord(row));
    }
  };
}
