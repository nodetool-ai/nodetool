/**
 * An in-memory store port for the handler tests: assets with bytes, threads,
 * and the ledger rows of the generation commands. Each method keeps the
 * contract the port states, and every call is recorded by name.
 */
import { randomUUID } from "node:crypto";

import type {
  AssetInfoEntry,
  GenerationAttachmentRecord,
  GenerationAttemptRecord,
  GenerationOutputRecord,
  GenerationRecord,
  ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";

type Port = ProcessingContextModelInterfaces;
type GenerationRecordCreate = Parameters<NonNullable<Port["createGenerationRecord"]>>[0]["row"];

interface StoredAsset {
  userId: string;
  info: AssetInfoEntry;
  bytes: Uint8Array | null;
}

export interface MemoryPort {
  port: Port;
  assets: Map<string, StoredAsset>;
  rows: Map<string, GenerationRecord>;
  attempts: Map<string, GenerationAttemptRecord>;
  outputs: Map<string, GenerationOutputRecord>;
  attachments: Map<string, GenerationAttachmentRecord>;
  threads: Set<string>;
  calls: string[];
  /** Store an asset the user owns. `bytes: null` is a row with no file. */
  addAsset(
    userId: string,
    id: string,
    contentType: string,
    bytes: Uint8Array | null,
    metadata?: Record<string, unknown> | null
  ): void;
  /** Store a generation row with the defaults a ledger row gets. */
  addRow(userId: string, row: Partial<GenerationRecord> & { id: string }): GenerationRecord;
}

function generationRow(
  userId: string,
  row: GenerationRecordCreate & { id: string }
): GenerationRecord {
  return {
    id: row.id,
    user_id: userId,
    provider: row.provider,
    model: row.model,
    node_id: row.node_id ?? "",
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
    parameters: row.parameters ?? null,
    status: row.status,
    error: row.error ?? null,
    asset_ids: row.asset_ids ?? null,
    provider_request_id: row.provider_request_id ?? null,
    idempotency_key: null,
    input_fingerprint: null,
    lifecycle_owner: "legacy",
    submission_status: "not_submitted",
    provider_status: "unknown",
    output_status: "pending",
    attachment_status: "none",
    accepted_at: null,
    lease_owner: null,
    lease_expires_at: null,
    lease_version: 0,
    next_check_at: null,
    cancel_requested_at: null,
    created_at: new Date().toISOString(),
    completed_at: row.completed_at ?? null,
    node_type: row.node_type,
    cost: row.cost ?? null,
    currency: row.currency ?? null,
    billing_unit: row.billing_unit ?? null,
    quantity: row.quantity ?? null,
    unit_price: row.unit_price ?? null,
    started_at: row.started_at ?? null,
    preset_ids: row.preset_ids ?? null,
    preset_warnings: row.preset_warnings ?? null
  };
}

const OPEN_DURABLE_STATUSES = new Set([
  "pending",
  "accepted",
  "submitting",
  "submitted",
  "submission_unknown",
  "recovering",
  "running"
]);

export function createMemoryPort(): MemoryPort {
  const assets = new Map<string, StoredAsset>();
  const rows = new Map<string, GenerationRecord>();
  const attempts = new Map<string, GenerationAttemptRecord>();
  const outputs = new Map<string, GenerationOutputRecord>();
  const attachments = new Map<string, GenerationAttachmentRecord>();
  const threads = new Set<string>();
  const newId = () => randomUUID().replaceAll("-", "");
  const now = () => new Date().toISOString();
  /** The attempt of `id` when the user owns its generation. */
  const ownedAttempt = (userId: string, id: string): GenerationAttemptRecord | null => {
    const attempt = attempts.get(id);
    return attempt && ownedRow(userId, attempt.generation_id) ? attempt : null;
  };
  /** True while `fence` holds the lease of the attempt that produced `output`. */
  const fenced = (
    output: GenerationOutputRecord,
    fence: { attemptId: string; workerId: string; leaseVersion: number }
  ): boolean => {
    const attempt = attempts.get(fence.attemptId);
    return (
      output.attempt_id === fence.attemptId &&
      attempt?.lease_owner === fence.workerId &&
      attempt.lease_version === fence.leaseVersion
    );
  };
  const calls: string[] = [];
  const owned = (userId: string, id: string): StoredAsset | null => {
    const asset = assets.get(id);
    return asset && asset.userId === userId ? asset : null;
  };
  const ownedRow = (userId: string, id: string): GenerationRecord | null => {
    const row = rows.get(id);
    return row && row.user_id === userId ? row : null;
  };
  const withoutParameters = (row: GenerationRecord): GenerationRecord => {
    const { parameters: _parameters, ...rest } = row;
    return rest;
  };

  const port: Port = {
    createAsset: async (args) => {
      calls.push("createAsset");
      const id = randomUUID().replaceAll("-", "");
      assets.set(id, {
        userId: args.userId,
        info: {
          id,
          content_type: args.contentType,
          name: args.name,
          metadata: args.metadata ?? null
        },
        bytes: args.content
      });
      return { id };
    },
    getAssetInfo: async ({ userId, assetId }) => {
      calls.push("getAssetInfo");
      return owned(userId, assetId)?.info ?? null;
    },
    readAssetBytes: async ({ userId, id }) => {
      calls.push("readAssetBytes");
      const asset = owned(userId, id);
      return asset?.bytes ? { asset: asset.info, bytes: asset.bytes } : null;
    },
    deleteAsset: async ({ userId, id }) => {
      calls.push("deleteAsset");
      return owned(userId, id) ? assets.delete(id) : false;
    },
    getThread: async ({ userId, id }) => {
      calls.push("getThread");
      return threads.has(`${userId}:${id}`)
        ? ({ id, user_id: userId } as unknown as Awaited<
            ReturnType<NonNullable<Port["getThread"]>>
          >)
        : null;
    },
    getGeneration: async ({ userId, id, includeParameters }) => {
      calls.push("getGeneration");
      const row = ownedRow(userId, id);
      if (!row) return null;
      return includeParameters ? { ...row } : withoutParameters(row);
    },
    createGenerationRecord: async ({ userId, row }) => {
      calls.push("createGenerationRecord");
      const id = row.id ?? randomUUID().replaceAll("-", "");
      // The daemon store refuses any other id, as `rows.put` does.
      if (!/^[0-9a-f]{32}$/.test(id)) {
        throw new Error("row input.row.id must be 32 lowercase hexadecimal characters");
      }
      if (rows.has(id)) return { ok: false, error: "conflict" };
      const created = generationRow(userId, { ...row, id });
      rows.set(id, created);
      return { ok: true, row: { ...created } };
    },
    updateGenerationRecord: async ({ userId, id, set, expect }) => {
      calls.push("updateGenerationRecord");
      const row = ownedRow(userId, id);
      if (!row) return { ok: false, error: "not_found" };
      if (expect) {
        for (const [key, value] of Object.entries(expect)) {
          if ((row as unknown as Record<string, unknown>)[key] !== value) {
            return { ok: false, error: "conflict" };
          }
        }
      }
      const updated = { ...row, ...set } as GenerationRecord;
      rows.set(id, updated);
      return { ok: true, row: { ...updated } };
    },
    listGenerationsByRequestIds: async ({ userId, requestIds, includeParameters }) => {
      calls.push("listGenerationsByRequestIds");
      const wanted = new Set(requestIds);
      return [...rows.values()]
        .filter((row) => row.user_id === userId && row.request_id && wanted.has(row.request_id))
        .sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""))
        .map((row) => (includeParameters ? { ...row } : withoutParameters(row)));
    },
    requestGenerationCancellation: async ({ userId, id, now }) => {
      calls.push("requestGenerationCancellation");
      const row = ownedRow(userId, id);
      if (!row) return { ok: false, error: "not_found" };
      if (row.lifecycle_owner !== "durable" || !OPEN_DURABLE_STATUSES.has(row.status)) {
        return { ok: false, error: "conflict" };
      }
      rows.set(id, { ...row, cancel_requested_at: now });
      return { ok: true };
    },
    recordGenerationAttempt: async ({ userId, generationId, provider }) => {
      calls.push("recordGenerationAttempt");
      if (!ownedRow(userId, generationId)) throw new Error(`Generation not found: ${generationId}`);
      const found = [...attempts.values()].find(
        (attempt) => attempt.generation_id === generationId && attempt.attempt_number === 1
      );
      if (found) return { ...found };
      const attempt: GenerationAttemptRecord = {
        id: newId(),
        generation_id: generationId,
        attempt_number: 1,
        provider,
        provider_account_ref: null,
        provider_request_id: null,
        provider_execution_id: null,
        gateway_request_id: null,
        endpoint: null,
        input_fingerprint: null,
        submission_status: "submitted",
        provider_status: "succeeded",
        raw_result_ref: null,
        lease_owner: null,
        lease_expires_at: null,
        lease_version: 0,
        next_check_at: null,
        check_attempts: 0,
        last_error: null,
        cancel_requested_at: null,
        created_at: now(),
        updated_at: now()
      };
      attempts.set(attempt.id, attempt);
      return { ...attempt };
    },
    claimAttemptLease: async ({ userId, id, workerId, now: at, expiresAt }) => {
      calls.push("claimAttemptLease");
      const attempt = ownedAttempt(userId, id);
      if (!attempt) return { ok: false, error: "not_found" };
      const free =
        attempt.lease_owner === null ||
        (attempt.lease_expires_at !== null && attempt.lease_expires_at <= at);
      if (!free) return { ok: false, error: "conflict" };
      const held = {
        ...attempt,
        lease_owner: workerId,
        lease_expires_at: expiresAt,
        lease_version: attempt.lease_version + 1
      };
      attempts.set(id, held);
      return { ok: true, row: { ...held } };
    },
    renewAttemptLease: async ({ userId, id, workerId, leaseVersion, expiresAt }) => {
      calls.push("renewAttemptLease");
      const attempt = ownedAttempt(userId, id);
      if (!attempt) return { ok: false, error: "not_found" };
      if (attempt.lease_owner !== workerId || attempt.lease_version !== leaseVersion) {
        return { ok: false, error: "conflict" };
      }
      attempts.set(id, { ...attempt, lease_expires_at: expiresAt });
      return { ok: true };
    },
    recordGenerationOutput: async ({ userId, generationId, attemptId, outputKey, outputIndex, outputType }) => {
      calls.push("recordGenerationOutput");
      if (!ownedRow(userId, generationId)) throw new Error(`Generation not found: ${generationId}`);
      const index = outputIndex ?? 0;
      const found = [...outputs.values()].find(
        (output) =>
          output.attempt_id === attemptId && output.output_key === outputKey && output.output_index === index
      );
      if (found) return { ...found };
      const output: GenerationOutputRecord = {
        id: newId(),
        generation_id: generationId,
        attempt_id: attemptId,
        output_key: outputKey,
        output_index: index,
        output_type: outputType ?? "media",
        provider_ref: null,
        raw_result: null,
        storage_key: null,
        asset_id: null,
        pending_import: null,
        status: "pending",
        error: null,
        created_at: now(),
        updated_at: now()
      };
      outputs.set(output.id, output);
      return { ...output };
    },
    listGenerationOutputs: async ({ userId, attemptId }) => {
      calls.push("listGenerationOutputs");
      if (!ownedAttempt(userId, attemptId)) return [];
      return [...outputs.values()]
        .filter((output) => output.attempt_id === attemptId)
        .sort((a, b) => a.output_index - b.output_index)
        .map((output) => ({ ...output }));
    },
    saveGenerationOutput: async ({ userId, id, state, fence }) => {
      calls.push("saveGenerationOutput");
      const output = outputs.get(id);
      if (!output || !ownedRow(userId, output.generation_id)) return { ok: false, error: "not_found" };
      if (!fenced(output, fence)) return { ok: false, error: "conflict" };
      const saved = { ...output, ...state, updated_at: now() } as GenerationOutputRecord;
      outputs.set(id, saved);
      return { ok: true, row: { ...saved } };
    },
    trackGenerationAttachment: async ({ userId, generationId, outputId, targetType, targetId, selected }) => {
      calls.push("trackGenerationAttachment");
      if (!ownedRow(userId, generationId)) throw new Error(`Generation not found: ${generationId}`);
      if (outputs.get(outputId)?.generation_id !== generationId) {
        throw new Error("Attachment output does not belong to generation");
      }
      const found = [...attachments.values()].find(
        (attachment) =>
          attachment.output_id === outputId &&
          attachment.target_type === targetType &&
          attachment.target_id === targetId
      );
      if (found) return { ...found };
      const attachment: GenerationAttachmentRecord = {
        id: newId(),
        generation_id: generationId,
        output_id: outputId,
        target_type: targetType,
        target_id: targetId,
        status: "pending",
        selected: selected ?? false,
        error: null,
        created_at: now(),
        updated_at: now()
      };
      attachments.set(attachment.id, attachment);
      return { ...attachment };
    },
    transitionGenerationAttachment: async ({ userId, id, change, fence }) => {
      calls.push("transitionGenerationAttachment");
      const attachment = attachments.get(id);
      if (!attachment || !ownedRow(userId, attachment.generation_id)) {
        return { ok: false, error: "not_found" };
      }
      const output = outputs.get(attachment.output_id);
      if (fence !== null && (!output || !fenced(output, fence))) return { ok: false, error: "conflict" };
      const moved = { ...attachment, ...change, updated_at: now() };
      attachments.set(id, moved);
      return { ok: true, row: { ...moved } };
    },
    listGenerationAttachments: async ({ userId, targetType, targetId }) => {
      calls.push("listGenerationAttachments");
      return [...attachments.values()]
        .filter(
          (attachment) =>
            attachment.target_type === targetType &&
            attachment.target_id === targetId &&
            ownedRow(userId, attachment.generation_id)
        )
        .map((attachment) => ({ ...attachment }));
    }
  };

  return {
    port,
    assets,
    rows,
    attempts,
    outputs,
    attachments,
    threads,
    calls,
    addAsset(userId, id, contentType, bytes, metadata = null) {
      assets.set(id, {
        userId,
        info: { id, content_type: contentType, name: id, metadata },
        bytes
      });
    },
    addRow(userId, row) {
      const created = {
        ...generationRow(userId, {
          provider: "fal_ai",
          model: "model",
          status: "running",
          ...row
        }),
        ...row
      };
      rows.set(row.id, created);
      return created;
    }
  };
}
