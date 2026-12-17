/**
 * The Drizzle side of the store port's generation record methods
 * (docs/plans/native-apps/sidecar.md, sections 3.4 and 4.1): the durable
 * lifecycle rows and the ledger rows. The daemon side of the same methods is
 * `packages/daemon-store`. Each method's contract and its daemon mapping are
 * on the port, in `@nodetool-ai/runtime-core`.
 *
 * Ownership: a read, a lease claim and a write that holds no lease check the
 * user against the generation row. A write under a lease also names the user
 * in its conditional update, so a call with another user's id and a valid
 * lease changes nothing.
 */
import {
  GenerationAttachment,
  GenerationAttempt,
  GenerationOutput,
  Prediction,
  MAX_RECONCILE_ATTEMPTS
} from "@nodetool-ai/models";
import type {
  DueGenerationAttempt,
  GenerationAttachmentRecord,
  GenerationAttemptRecord,
  GenerationOutputRecord,
  GenerationRecord,
  GenerationRecordCreate,
  GenerationLeaseFence,
  ProcessingContextModelInterfaces,
  WriteRefusal
} from "@nodetool-ai/runtime";
import type {
  GenerationMaintenanceStore,
  GenerationStore
} from "@nodetool-ai/generation-services";

/** The generation record methods a Drizzle host serves. */
export type DrizzleGenerationRecords = GenerationStore &
  GenerationMaintenanceStore &
  Required<
    Pick<
      ProcessingContextModelInterfaces,
      "listGenerationsToReconcile" | "listGenerationAttachments" | "recordGenerationAttempt"
    >
  >;

function refused(error: WriteRefusal["error"]): WriteRefusal {
  return { ok: false, error };
}

function generationRecord(
  row: Prediction,
  includeParameters = false
): GenerationRecord {
  const record: GenerationRecord = {
    id: row.id,
    user_id: row.user_id,
    provider: row.provider,
    model: row.model,
    node_id: row.node_id,
    capability: row.capability ?? null,
    workflow_id: row.workflow_id ?? null,
    project_id: row.project_id ?? null,
    document_id: row.document_id ?? null,
    surface: row.surface ?? null,
    thread_id: row.thread_id ?? null,
    tool_call_id: row.tool_call_id ?? null,
    request_id: row.request_id ?? null,
    job_id: row.job_id ?? null,
    metadata: row.metadata ?? null,
    status: row.status,
    error: row.error ?? null,
    asset_ids: row.asset_ids ?? null,
    provider_request_id: row.provider_request_id ?? null,
    idempotency_key: row.idempotency_key ?? null,
    input_fingerprint: row.input_fingerprint ?? null,
    lifecycle_owner: row.lifecycle_owner,
    submission_status: row.submission_status,
    provider_status: row.provider_status,
    output_status: row.output_status,
    attachment_status: row.attachment_status,
    accepted_at: row.accepted_at ?? null,
    lease_owner: row.lease_owner ?? null,
    lease_expires_at: row.lease_expires_at ?? null,
    lease_version: row.lease_version,
    next_check_at: row.next_check_at ?? null,
    cancel_requested_at: row.cancel_requested_at ?? null,
    created_at: row.created_at ?? null,
    completed_at: row.completed_at ?? null,
    node_type: row.node_type ?? "",
    cost: row.cost ?? null,
    currency: row.currency ?? null,
    billing_unit: row.billing_unit ?? null,
    quantity: row.quantity ?? null,
    unit_price: row.unit_price ?? null,
    duration: row.duration ?? null,
    started_at: row.started_at ?? null,
    reconciled_at: row.reconciled_at ?? null,
    reconcile_attempts: row.reconcile_attempts ?? 0,
    preset_ids: row.preset_ids ?? null,
    preset_warnings: row.preset_warnings ?? null
  };
  if (includeParameters) record.parameters = row.parameters ?? null;
  return record;
}

function attemptRecord(row: GenerationAttempt): GenerationAttemptRecord {
  return {
    id: row.id,
    generation_id: row.generation_id,
    attempt_number: row.attempt_number,
    provider: row.provider,
    provider_account_ref: row.provider_account_ref ?? null,
    provider_request_id: row.provider_request_id ?? null,
    provider_execution_id: row.provider_execution_id ?? null,
    gateway_request_id: row.gateway_request_id ?? null,
    endpoint: row.endpoint ?? null,
    input_fingerprint: row.input_fingerprint ?? null,
    submission_status: row.submission_status,
    provider_status: row.provider_status,
    raw_result_ref: row.raw_result_ref ?? null,
    lease_owner: row.lease_owner ?? null,
    lease_expires_at: row.lease_expires_at ?? null,
    lease_version: row.lease_version,
    next_check_at: row.next_check_at ?? null,
    check_attempts: row.check_attempts ?? 0,
    last_error: row.last_error ?? null,
    cancel_requested_at: row.cancel_requested_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function outputRecord(row: GenerationOutput): GenerationOutputRecord {
  return {
    id: row.id,
    generation_id: row.generation_id,
    attempt_id: row.attempt_id,
    output_key: row.output_key,
    output_index: row.output_index,
    output_type: row.output_type,
    provider_ref: row.provider_ref ?? null,
    raw_result: row.raw_result ?? null,
    storage_key: row.storage_key ?? null,
    asset_id: row.asset_id ?? null,
    pending_import: row.pending_import ?? null,
    status: row.status,
    error: row.error ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function attachmentRecord(
  row: GenerationAttachment
): GenerationAttachmentRecord {
  return {
    id: row.id,
    generation_id: row.generation_id,
    output_id: row.output_id,
    target_type: row.target_type,
    target_id: row.target_id,
    status: row.status,
    selected: Boolean(row.selected),
    error: row.error ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

/** The insert columns of a ledger row: the fields the caller set. */
function predictionColumns(row: GenerationRecordCreate): Partial<GenerationRecordCreate> {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined)
  ) satisfies Partial<GenerationRecordCreate>;
}

/** The user's generation, without `parameters`. */
async function ownedGeneration(
  userId: string,
  id: string
): Promise<Prediction | null> {
  const row = await Prediction.findForRecovery(id);
  return row && row.user_id === userId ? row : null;
}

async function ownedAttempt(
  userId: string,
  id: string
): Promise<GenerationAttempt | null> {
  const attempt = await GenerationAttempt.findById(id);
  if (!attempt) return null;
  return (await ownedGeneration(userId, attempt.generation_id)) ? attempt : null;
}

async function ownedOutput(
  userId: string,
  id: string
): Promise<GenerationOutput | null> {
  const output = await GenerationOutput.get<GenerationOutput>(id);
  if (!output) return null;
  return (await ownedGeneration(userId, output.generation_id)) ? output : null;
}

async function ownedAttachment(
  userId: string,
  id: string
): Promise<GenerationAttachment | null> {
  const attachment = await GenerationAttachment.get<GenerationAttachment>(id);
  if (!attachment) return null;
  return (await ownedGeneration(userId, attachment.generation_id))
    ? attachment
    : null;
}

/**
 * The answer to a confirm of a ready output: ok for the same asset while
 * `fence` still holds the attempt lease, so a stale worker is fenced out.
 */
async function replayedConfirm(
  output: GenerationOutput,
  assetId: string,
  fence: GenerationLeaseFence
): Promise<{ ok: true; row: GenerationOutputRecord } | WriteRefusal> {
  if (output.asset_id !== assetId) return refused("conflict");
  const attempt = await GenerationAttempt.findById(fence.attemptId);
  const held =
    attempt?.lease_owner === fence.workerId &&
    attempt.lease_version === fence.leaseVersion;
  return held ? { ok: true, row: outputRecord(output) } : refused("conflict");
}

/** A failed conditional write: `conflict` when the user's row exists. */
async function refusalFor(found: Promise<unknown>): Promise<WriteRefusal> {
  return refused((await found) ? "conflict" : "not_found");
}

export function drizzleGenerationRecords(): DrizzleGenerationRecords {
  return {
    acceptGeneration: async ({ userId, input }) => {
      const accepted = await Prediction.acceptGenerationWithAttempt({
        ...input,
        user_id: userId
      });
      return {
        created: accepted.created,
        generation: generationRecord(accepted.generation),
        attempt: attemptRecord(accepted.attempt)
      };
    },
    getGeneration: async ({ userId, id, includeParameters }) => {
      const row = includeParameters
        ? await Prediction.findForUser(userId, id)
        : await ownedGeneration(userId, id);
      return row ? generationRecord(row, includeParameters) : null;
    },
    claimGenerationLease: async ({ userId, id, workerId, now, expiresAt }) => {
      if (!(await ownedGeneration(userId, id))) return refused("not_found");
      const claimed = await Prediction.claimGenerationLease(
        id,
        workerId,
        now,
        expiresAt
      );
      return claimed
        ? { ok: true, row: generationRecord(claimed) }
        : refused("conflict");
    },
    renewGenerationLease: async ({
      userId,
      id,
      workerId,
      leaseVersion,
      expiresAt
    }) =>
      (await Prediction.renewGenerationLease(
        id,
        workerId,
        leaseVersion,
        expiresAt,
        userId
      ))
        ? { ok: true }
        : refusalFor(ownedGeneration(userId, id)),
    bindGenerationRequest: async ({
      userId,
      id,
      workerId,
      leaseVersion,
      providerRequestId
    }) =>
      (await Prediction.bindProviderRequest(
        id,
        workerId,
        leaseVersion,
        providerRequestId,
        userId
      ))
        ? { ok: true }
        : refusalFor(ownedGeneration(userId, id)),
    transitionGeneration: async ({ userId, id, workerId, leaseVersion, set }) => {
      const row = await Prediction.transitionDurable(
        id,
        workerId,
        leaseVersion,
        set,
        userId
      );
      return row
        ? { ok: true, row: generationRecord(row) }
        : refusalFor(ownedGeneration(userId, id));
    },
    settleGenerationAttachments: async ({ userId, id, status }) => {
      if (!(await ownedGeneration(userId, id))) return refused("not_found");
      return (await Prediction.settleAttachments(id, status))
        ? { ok: true }
        : refused("conflict");
    },
    getGenerationAttempt: async ({ userId, id }) => {
      const attempt = await ownedAttempt(userId, id);
      return attempt ? attemptRecord(attempt) : null;
    },
    claimAttemptLease: async ({ userId, id, workerId, now, expiresAt }) => {
      if (!(await ownedAttempt(userId, id))) return refused("not_found");
      const claimed = await GenerationAttempt.claimLease(
        id,
        workerId,
        now,
        expiresAt
      );
      return claimed
        ? { ok: true, row: attemptRecord(claimed) }
        : refused("conflict");
    },
    renewAttemptLease: async ({ userId, id, workerId, leaseVersion, expiresAt }) =>
      (await GenerationAttempt.renewLease(
        id,
        workerId,
        leaseVersion,
        expiresAt,
        userId
      ))
        ? { ok: true }
        : refusalFor(ownedAttempt(userId, id)),
    bindAttemptRequest: async ({
      userId,
      id,
      workerId,
      leaseVersion,
      providerRequestId
    }) =>
      (await GenerationAttempt.bindProviderRequest(
        id,
        workerId,
        leaseVersion,
        providerRequestId,
        userId
      ))
        ? { ok: true }
        : refusalFor(ownedAttempt(userId, id)),
    transitionAttempt: async ({ userId, id, workerId, leaseVersion, set }) => {
      const row = await GenerationAttempt.transition(
        id,
        workerId,
        leaseVersion,
        set,
        userId
      );
      return row
        ? { ok: true, row: attemptRecord(row) }
        : refusalFor(ownedAttempt(userId, id));
    },
    listDueGenerationAttempts: async ({ userId, now, limit }) => {
      // The query filters by owner before its limit, so one user's due
      // attempts do not hide another's. Each generation is read once for its
      // owner, however many of its attempts are due.
      const due = await GenerationAttempt.recoverable(now, limit, userId ?? undefined);
      const owners = new Map<string, string | null>();
      const answer: DueGenerationAttempt[] = [];
      for (const attempt of due) {
        let owner = owners.get(attempt.generation_id);
        if (owner === undefined) {
          owner =
            (await Prediction.findForRecovery(attempt.generation_id))?.user_id ??
            null;
          owners.set(attempt.generation_id, owner);
        }
        if (owner === null || (userId !== null && owner !== userId)) continue;
        answer.push({ ...attemptRecord(attempt), user_id: owner });
      }
      return answer;
    },
    recordGenerationOutput: async ({
      userId,
      generationId,
      attemptId,
      outputKey,
      outputIndex,
      outputType,
      providerRef,
      rawResult
    }) => {
      if (!(await ownedGeneration(userId, generationId))) {
        throw new Error(`Generation not found: ${generationId}`);
      }
      const row = await GenerationOutput.upsertOutput({
        generation_id: generationId,
        attempt_id: attemptId,
        output_key: outputKey,
        output_index: outputIndex ?? 0,
        output_type: outputType ?? "media",
        provider_ref: providerRef ?? null,
        raw_result: rawResult ?? null
      });
      return outputRecord(row);
    },
    listGenerationOutputs: async ({ userId, attemptId }) => {
      if (!(await ownedAttempt(userId, attemptId))) return [];
      return (await GenerationOutput.forAttempt(attemptId)).map(outputRecord);
    },
    saveGenerationOutput: async ({ userId, id, state, fence }) => {
      const saved = await GenerationOutput.transition(id, state, fence, {
        ownerId: userId
      });
      return saved
        ? { ok: true, row: outputRecord(saved) }
        : refusalFor(ownedOutput(userId, id));
    },
    confirmGenerationOutput: async ({ userId, id, assetId, storageKey, fence }) => {
      const current = await ownedOutput(userId, id);
      if (!current) return refused("not_found");
      if (current.attempt_id !== fence.attemptId) return refused("conflict");
      if (current.status === "ready") return replayedConfirm(current, assetId, fence);
      if (current.pending_import && current.pending_import.assetId !== assetId) {
        return refused("conflict");
      }
      const confirmed = await GenerationOutput.transition(
        id,
        {
          status: "ready",
          asset_id: assetId,
          error: null,
          pending_import: null,
          ...(storageKey !== undefined && { storage_key: storageKey })
        },
        fence,
        {
          ownerId: userId,
          expect: { status: current.status, pendingImport: current.pending_import ?? null }
        }
      );
      if (confirmed) return { ok: true, row: outputRecord(confirmed) };
      // A racing confirm of the same asset is a replay.
      const after = await ownedOutput(userId, id);
      if (!after) return refused("not_found");
      return after.status === "ready"
        ? replayedConfirm(after, assetId, fence)
        : refused("conflict");
    },
    trackGenerationAttachment: async ({
      userId,
      generationId,
      outputId,
      targetType,
      targetId,
      selected
    }) => {
      if (!(await ownedGeneration(userId, generationId))) {
        throw new Error(`Generation not found: ${generationId}`);
      }
      const row = await GenerationAttachment.upsertAttachment({
        generation_id: generationId,
        output_id: outputId,
        target_type: targetType,
        target_id: targetId,
        selected: selected ?? false
      });
      return attachmentRecord(row);
    },
    transitionGenerationAttachment: async ({ userId, id, change, fence }) => {
      const row = await GenerationAttachment.transition(id, change, fence ?? undefined, userId);
      return row
        ? { ok: true, row: attachmentRecord(row) }
        : refusalFor(ownedAttachment(userId, id));
    },
    listGenerationAttachments: async ({ userId, targetType, targetId }) =>
      (await GenerationAttachment.forTarget(userId, targetType, targetId)).map(attachmentRecord),
    recordGenerationAttempt: async ({ userId, generationId, provider }) => {
      if (!(await ownedGeneration(userId, generationId))) {
        throw new Error(`Generation not found: ${generationId}`);
      }
      const { attempt } = await GenerationAttempt.ensureForGeneration({
        generation_id: generationId,
        provider,
        submission_status: "submitted",
        provider_status: "succeeded"
      });
      return attemptRecord(attempt);
    },
    createGenerationRecord: async ({ userId, row }) => {
      if (row.id && (await Prediction.get<Prediction>(row.id))) {
        return refused("conflict");
      }
      try {
        const created = await Prediction.create<Prediction>({
          ...predictionColumns(row),
          user_id: userId
        });
        return { ok: true, row: generationRecord(created) };
      } catch (error) {
        // A racing writer took the id between the read and the insert.
        if (row.id && (await Prediction.get<Prediction>(row.id))) {
          return refused("conflict");
        }
        throw error;
      }
    },
    updateGenerationRecord: async ({ userId, id, set, expect }) => {
      const row = await Prediction.updateForUserIf(userId, id, { ...set }, expect);
      return row
        ? { ok: true, row: generationRecord(row) }
        : refused((await Prediction.findForUser(userId, id)) ? "conflict" : "not_found");
    },
    listGenerationsByRequestIds: async ({ userId, requestIds, includeParameters }) =>
      (await Prediction.byRequestIds(userId, requestIds)).map((row) =>
        generationRecord(row, includeParameters)
      ),
    requestGenerationCancellation: async ({ userId, id, now }) => {
      if (await Prediction.requestCancellation(id, userId, now)) return { ok: true };
      return refused((await Prediction.findForUser(userId, id)) ? "conflict" : "not_found");
    },
    listGenerationsToReconcile: async ({ userId, maxAttempts, limit }) =>
      (await Prediction.reconcileQueue(limit))
        .filter(
          (row) =>
            (userId === null || row.user_id === userId) &&
            (row.reconcile_attempts ?? 0) < Math.min(maxAttempts, MAX_RECONCILE_ATTEMPTS)
        )
        .map((row) => generationRecord(row)),
    listInterruptedGenerations: async ({ userId, startedBefore, limit }) =>
      (await Prediction.interruptedCandidates(startedBefore, limit, userId)).map(
        (row) => generationRecord(row)
      )
  };
}
