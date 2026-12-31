/**
 * An in-memory store port for the durable fal lifecycle and its recovery:
 * generations, attempts, outputs and assets, with the lease rules the port
 * states. It saves streamed assets in one of two ways:
 * - `"id"`: as the Drizzle store does. A caller's `id` names the asset, and a
 *   replay of that id answers the stored asset.
 * - `"staging"`: as the daemon store does. The store picks the asset id,
 *   stages the bytes, calls `onStaged` and then publishes them. A recorded
 *   handle can be published again with `importStagedAsset`.
 */
import { randomUUID } from "node:crypto";
import { isDurableQueueProvider } from "../src/lifecycle.js";

import type {
  AssetFromStreamParams,
  AssetInfoEntry,
  ConditionalRowWrite,
  GenerationAttemptRecord,
  GenerationLeaseFence,
  GenerationOutputRecord,
  GenerationRecord,
  ProcessingContextModelInterfaces,
  WriteRefusal
} from "@nodetool-ai/runtime";

type Port = ProcessingContextModelInterfaces;

export type AssetSaving = "id" | "staging";

export interface StoredAsset {
  readonly userId: string;
  readonly info: AssetInfoEntry;
  readonly bytes: Uint8Array;
}

export interface DurableMemoryStore {
  readonly port: Port;
  readonly generations: Map<string, GenerationRecord>;
  readonly attempts: Map<string, GenerationAttemptRecord>;
  readonly outputs: Map<string, GenerationOutputRecord>;
  /** The published assets. A staged import counts once it is published. */
  readonly assets: Map<string, StoredAsset>;
}

const newId = (): string => randomUUID().replaceAll("-", "");

/**
 * The time from acceptance to the first recovery check, so the live caller
 * claims the lease first. The Drizzle and daemon stores use the same value.
 */
const ACCEPTED_RECOVERY_GRACE_MS = 60_000;

const OPEN_GENERATION_STATUSES = new Set([
  "pending",
  "accepted",
  "submitting",
  "submitted",
  "submission_unknown",
  "recovering",
  "running",
  "needs_attention"
]);
const DUE_SUBMISSIONS = new Set([
  "accepted",
  "submitting",
  "submitted",
  "submission_unknown"
]);
const DUE_PROVIDER_STATUSES = new Set([
  "unknown",
  "queued",
  "running",
  "succeeded"
]);

function refused(error: WriteRefusal["error"]): WriteRefusal {
  return { ok: false, error };
}

function leaseFree(
  row: { lease_owner: string | null; lease_expires_at: string | null },
  now: string
): boolean {
  return (
    row.lease_owner === null ||
    (row.lease_expires_at !== null && row.lease_expires_at <= now)
  );
}

/**
 * The order of due attempts, as the Drizzle store sorts them: no check
 * first, then the oldest check, then the oldest row. The sort is stable, so
 * rows that tie keep their insertion order.
 */
function dueOrder(a: GenerationAttemptRecord, b: GenerationAttemptRecord): number {
  if (a.next_check_at !== b.next_check_at) {
    if (a.next_check_at === null) return -1;
    if (b.next_check_at === null) return 1;
    return a.next_check_at < b.next_check_at ? -1 : 1;
  }
  if (a.created_at === b.created_at) return 0;
  return a.created_at < b.created_at ? -1 : 1;
}

/** The fields of `patch` that are set, so an unset field keeps its value. */
function definedFields<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined)
  ) as Partial<T>;
}

async function readAll(stream: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return new Uint8Array(Buffer.concat(chunks));
}

export function createDurableMemoryStore(options: {
  readonly saving: AssetSaving;
  /** Called after each asset is published, with its id. */
  readonly onPublished?: (assetId: string) => void;
}): DurableMemoryStore {
  const generations = new Map<string, GenerationRecord>();
  const attempts = new Map<string, GenerationAttemptRecord>();
  const outputs = new Map<string, GenerationOutputRecord>();
  const assets = new Map<string, StoredAsset>();
  const staged = new Map<
    string,
    { userId: string; assetId: string; name: string; contentType: string; bytes: Uint8Array }
  >();
  const published = new Map<string, string>();

  const ownedGeneration = (userId: string, id: string) => {
    const row = generations.get(id);
    return row && row.user_id === userId ? row : null;
  };
  const ownedAttempt = (userId: string, id: string) => {
    const row = attempts.get(id);
    return row && ownedGeneration(userId, row.generation_id) ? row : null;
  };
  const ownedOutput = (userId: string, id: string) => {
    const row = outputs.get(id);
    return row && ownedGeneration(userId, row.generation_id) ? row : null;
  };
  const ownedAsset = (userId: string, id: string) => {
    const asset = assets.get(id);
    return asset && asset.userId === userId ? asset : null;
  };
  const fenceHeld = (
    output: GenerationOutputRecord,
    fence: GenerationLeaseFence
  ): boolean => {
    const attempt = attempts.get(fence.attemptId);
    return (
      output.attempt_id === fence.attemptId &&
      attempt?.lease_owner === fence.workerId &&
      attempt.lease_version === fence.leaseVersion
    );
  };
  const holdsGeneration = (
    row: GenerationRecord,
    workerId: string,
    leaseVersion: number
  ) => row.lease_owner === workerId && row.lease_version === leaseVersion;
  const holdsAttempt = (
    row: GenerationAttemptRecord,
    workerId: string,
    leaseVersion: number
  ) => row.lease_owner === workerId && row.lease_version === leaseVersion;

  const store = (
    userId: string,
    id: string,
    name: string,
    contentType: string,
    bytes: Uint8Array
  ): AssetInfoEntry => {
    const info: AssetInfoEntry = { id, name, content_type: contentType, metadata: null };
    assets.set(id, { userId, info, bytes });
    options.onPublished?.(id);
    return info;
  };
  const publish = (handle: string): AssetInfoEntry => {
    const entry = staged.get(handle);
    if (!entry) throw new Error(`No staged import ${handle}`);
    staged.delete(handle);
    published.set(handle, entry.assetId);
    return store(entry.userId, entry.assetId, entry.name, entry.contentType, entry.bytes);
  };

  const streamAsset = async (args: AssetFromStreamParams): Promise<AssetInfoEntry> => {
    if (args.id !== undefined) {
      const replayed = ownedAsset(args.userId, args.id);
      if (replayed) {
        await args.stream[Symbol.asyncIterator]().return?.();
        return replayed.info;
      }
    }
    const bytes = await readAll(args.stream);
    if (options.saving === "id") {
      return store(args.userId, args.id ?? newId(), args.name, args.contentType, bytes);
    }
    const handle = newId();
    const assetId = newId();
    staged.set(handle, {
      userId: args.userId,
      assetId,
      name: args.name,
      contentType: args.contentType,
      bytes
    });
    args.signal?.throwIfAborted();
    await args.onStaged?.({ handle, assetId });
    return publish(handle);
  };

  const unused = (name: string) => async (): Promise<never> => {
    throw new Error(`${name} is not part of this case`);
  };

  const port: Port = {
    ...(options.saving === "id" && {
      createAsset: async (args) =>
        store(args.userId, newId(), args.name, args.contentType, args.content)
    }),
    getAssetInfo: async ({ userId, assetId }) => ownedAsset(userId, assetId)?.info ?? null,
    createAssetFromStream: streamAsset,
    importStagedAsset: async ({ userId, handle }) => {
      const assetId = published.get(handle);
      if (assetId) {
        const asset = ownedAsset(userId, assetId);
        if (asset) return { ok: true, asset: asset.info, replayed: true };
      }
      const entry = staged.get(handle);
      if (entry && entry.userId === userId) {
        return { ok: true, asset: publish(handle), replayed: false };
      }
      return { ok: false, error: "not_found" };
    },

    acceptGeneration: async ({ userId, input }) => {
      const existing = [...generations.values()].find(
        (row) => row.user_id === userId && row.idempotency_key === input.idempotency_key
      );
      if (existing) {
        if (existing.input_fingerprint !== input.input_fingerprint) {
          throw new Error(
            `Idempotency key ${input.idempotency_key} was already used with different input`
          );
        }
        const attempt = [...attempts.values()].find(
          (row) => row.generation_id === existing.id
        );
        if (!attempt) throw new Error("The generation has no attempt");
        return { created: false, generation: { ...existing }, attempt: { ...attempt } };
      }
      const acceptedAt = Date.now();
      const now = new Date(acceptedAt).toISOString();
      const firstCheck = new Date(acceptedAt + ACCEPTED_RECOVERY_GRACE_MS).toISOString();
      const generation: GenerationRecord = {
        id: input.id ?? newId(),
        user_id: userId,
        provider: input.provider,
        model: input.model,
        node_id: input.node_id ?? "",
        capability: input.capability ?? null,
        workflow_id: input.workflow_id ?? null,
        project_id: input.project_id ?? null,
        document_id: input.document_id ?? null,
        surface: input.surface ?? null,
        thread_id: input.thread_id ?? null,
        tool_call_id: input.tool_call_id ?? null,
        request_id: input.request_id ?? null,
        job_id: input.job_id ?? null,
        metadata: input.metadata ?? null,
        parameters: input.parameters ?? null,
        status: "pending",
        error: null,
        asset_ids: null,
        provider_request_id: null,
        idempotency_key: input.idempotency_key,
        input_fingerprint: input.input_fingerprint,
        lifecycle_owner: "durable",
        submission_status: "accepted",
        provider_status: "unknown",
        output_status: "pending",
        attachment_status: "none",
        accepted_at: now,
        lease_owner: null,
        lease_expires_at: null,
        lease_version: 0,
        next_check_at: firstCheck,
        cancel_requested_at: null,
        created_at: now,
        completed_at: null
      };
      const attempt: GenerationAttemptRecord = {
        id: newId(),
        generation_id: generation.id,
        attempt_number: 1,
        provider: input.provider,
        provider_account_ref: input.provider_account_ref ?? null,
        provider_request_id: null,
        provider_execution_id: null,
        gateway_request_id: null,
        endpoint: input.endpoint ?? null,
        input_fingerprint: input.input_fingerprint,
        submission_status: "accepted",
        provider_status: "unknown",
        raw_result_ref: null,
        lease_owner: null,
        lease_expires_at: null,
        lease_version: 0,
        next_check_at: firstCheck,
        check_attempts: 0,
        last_error: null,
        cancel_requested_at: null,
        created_at: now,
        updated_at: now
      };
      generations.set(generation.id, generation);
      attempts.set(attempt.id, attempt);
      return { created: true, generation: { ...generation }, attempt: { ...attempt } };
    },
    getGeneration: async ({ userId, id, includeParameters }) => {
      const row = ownedGeneration(userId, id);
      if (!row) return null;
      if (includeParameters) return { ...row };
      const copy = { ...row };
      delete copy.parameters;
      return copy;
    },
    claimGenerationLease: async ({ userId, id, workerId, now, expiresAt }) => {
      const row = ownedGeneration(userId, id);
      if (!row) return refused("not_found");
      const open =
        OPEN_GENERATION_STATUSES.has(row.status) ||
        ((row.status === "completed" || row.status === "cancelled") &&
          (row.output_status !== "ready" || row.provider_status !== "succeeded"));
      if (row.lifecycle_owner !== "durable" || !leaseFree(row, now) || !open) {
        return refused("conflict");
      }
      const claimed = {
        ...row,
        lease_owner: workerId,
        lease_expires_at: expiresAt,
        lease_version: row.lease_version + 1
      };
      generations.set(id, claimed);
      return { ok: true, row: { ...claimed } };
    },
    renewGenerationLease: async ({ userId, id, workerId, leaseVersion, expiresAt }) => {
      const row = ownedGeneration(userId, id);
      if (!row) return refused("not_found");
      if (!holdsGeneration(row, workerId, leaseVersion)) return refused("conflict");
      generations.set(id, { ...row, lease_expires_at: expiresAt });
      return { ok: true };
    },
    bindGenerationRequest: async ({ userId, id, workerId, leaseVersion, providerRequestId }) => {
      const row = ownedGeneration(userId, id);
      if (!row) return refused("not_found");
      if (!holdsGeneration(row, workerId, leaseVersion) || row.provider_request_id !== null) {
        return refused("conflict");
      }
      generations.set(id, {
        ...row,
        provider_request_id: providerRequestId,
        submission_status: "submitted",
        provider_status: "queued"
      });
      return { ok: true };
    },
    transitionGeneration: async ({ userId, id, workerId, leaseVersion, set }) => {
      const row = ownedGeneration(userId, id);
      if (!row) return refused("not_found");
      if (!holdsGeneration(row, workerId, leaseVersion)) return refused("conflict");
      const updated = { ...row, ...definedFields(set) } as GenerationRecord;
      generations.set(id, updated);
      return { ok: true, row: { ...updated } };
    },
    settleGenerationAttachments: async ({ userId, id, status }) => {
      const row = ownedGeneration(userId, id);
      if (!row) return refused("not_found");
      if (!["pending", "ready", "retrying"].includes(row.attachment_status)) {
        return refused("conflict");
      }
      generations.set(id, { ...row, attachment_status: status, next_check_at: null });
      return { ok: true };
    },
    getGenerationAttempt: async ({ userId, id }) => {
      const row = ownedAttempt(userId, id);
      return row ? { ...row } : null;
    },
    claimAttemptLease: async ({ userId, id, workerId, now, expiresAt }) => {
      const row = ownedAttempt(userId, id);
      if (!row) return refused("not_found");
      if (!leaseFree(row, now)) return refused("conflict");
      const claimed = {
        ...row,
        lease_owner: workerId,
        lease_expires_at: expiresAt,
        lease_version: row.lease_version + 1,
        updated_at: now
      };
      attempts.set(id, claimed);
      return { ok: true, row: { ...claimed } };
    },
    renewAttemptLease: async ({ userId, id, workerId, leaseVersion, expiresAt }) => {
      const row = ownedAttempt(userId, id);
      if (!row) return refused("not_found");
      if (!holdsAttempt(row, workerId, leaseVersion)) return refused("conflict");
      attempts.set(id, { ...row, lease_expires_at: expiresAt });
      return { ok: true };
    },
    bindAttemptRequest: async ({ userId, id, workerId, leaseVersion, providerRequestId }) => {
      const row = ownedAttempt(userId, id);
      if (!row) return refused("not_found");
      if (!holdsAttempt(row, workerId, leaseVersion) || row.provider_request_id !== null) {
        return refused("conflict");
      }
      attempts.set(id, {
        ...row,
        provider_request_id: providerRequestId,
        submission_status: "submitted",
        provider_status: "queued",
        updated_at: new Date().toISOString()
      });
      return { ok: true };
    },
    transitionAttempt: async ({ userId, id, workerId, leaseVersion, set }) => {
      const row = ownedAttempt(userId, id);
      if (!row) return refused("not_found");
      if (!holdsAttempt(row, workerId, leaseVersion)) return refused("conflict");
      const updated = {
        ...row,
        ...definedFields(set),
        updated_at: new Date().toISOString()
      } as GenerationAttemptRecord;
      attempts.set(id, updated);
      return { ok: true, row: { ...updated } };
    },
    listDueGenerationAttempts: async ({ userId, now, limit }) =>
      [...attempts.values()]
        .filter((row) => {
          const owner = generations.get(row.generation_id)?.user_id;
          return (
            owner !== undefined &&
            (userId === null || owner === userId) &&
            isDurableQueueProvider(row.provider) &&
            DUE_SUBMISSIONS.has(row.submission_status) &&
            DUE_PROVIDER_STATUSES.has(row.provider_status) &&
            leaseFree(row, now) &&
            (row.next_check_at === null
              ? row.provider_status !== "succeeded"
              : row.next_check_at <= now)
          );
        })
        .sort(dueOrder)
        .slice(0, limit)
        .map((row) => ({
          ...row,
          user_id: generations.get(row.generation_id)?.user_id ?? ""
        })),
    recordGenerationOutput: async (args) => {
      if (!ownedGeneration(args.userId, args.generationId)) {
        throw new Error(`Generation not found: ${args.generationId}`);
      }
      if (attempts.get(args.attemptId)?.generation_id !== args.generationId) {
        throw new Error("Output attempt does not belong to generation");
      }
      const outputIndex = args.outputIndex ?? 0;
      const existing = [...outputs.values()].find(
        (row) =>
          row.generation_id === args.generationId &&
          row.attempt_id === args.attemptId &&
          row.output_key === args.outputKey &&
          row.output_index === outputIndex
      );
      if (existing) return { ...existing };
      const now = new Date().toISOString();
      const created: GenerationOutputRecord = {
        id: newId(),
        generation_id: args.generationId,
        attempt_id: args.attemptId,
        output_key: args.outputKey,
        output_index: outputIndex,
        output_type: args.outputType ?? "media",
        provider_ref: args.providerRef ?? null,
        raw_result: args.rawResult ?? null,
        storage_key: null,
        asset_id: null,
        pending_import: null,
        status: "pending",
        error: null,
        created_at: now,
        updated_at: now
      };
      outputs.set(created.id, created);
      return { ...created };
    },
    listGenerationOutputs: async ({ userId, attemptId }) =>
      [...outputs.values()]
        .filter((row) => row.attempt_id === attemptId && ownedOutput(userId, row.id))
        .sort((a, b) => a.output_index - b.output_index)
        .map((row) => ({ ...row })),
    saveGenerationOutput: async ({ userId, id, state, fence }) => {
      const row = ownedOutput(userId, id);
      if (!row) return refused("not_found");
      if (!fenceHeld(row, fence)) return refused("conflict");
      if (row.status === "ready" && state.status !== "ready") return refused("conflict");
      const updated = {
        ...row,
        ...definedFields(state),
        updated_at: new Date().toISOString()
      } as GenerationOutputRecord;
      outputs.set(id, updated);
      return { ok: true, row: { ...updated } };
    },
    confirmGenerationOutput: async ({
      userId,
      id,
      assetId,
      storageKey,
      fence
    }): Promise<ConditionalRowWrite<GenerationOutputRecord>> => {
      const row = ownedOutput(userId, id);
      if (!row) return refused("not_found");
      if (!fenceHeld(row, fence)) return refused("conflict");
      if (row.status === "ready") {
        return row.asset_id === assetId ? { ok: true, row: { ...row } } : refused("conflict");
      }
      if (row.pending_import && row.pending_import.assetId !== assetId) {
        return refused("conflict");
      }
      const updated: GenerationOutputRecord = {
        ...row,
        status: "ready",
        asset_id: assetId,
        error: null,
        pending_import: null,
        ...(storageKey !== undefined && { storage_key: storageKey }),
        updated_at: new Date().toISOString()
      };
      outputs.set(id, updated);
      return { ok: true, row: { ...updated } };
    },
    listGenerationAttempts: async ({
      userId,
      generationId
    }: {
      userId: string;
      generationId: string;
    }): Promise<GenerationAttemptRecord[]> => {
      if (!ownedGeneration(userId, generationId)) return [];
      return [...attempts.values()]
        .filter((row) => row.generation_id === generationId)
        .sort((a, b) => a.attempt_number - b.attempt_number)
        .map((row) => ({ ...row }));
    },
    recordGenerationAttempt: async ({
      userId,
      generationId,
      provider,
      attemptNumber,
      providerAccountRef,
      endpoint,
      submissionStatus,
      providerStatus
    }: {
      userId: string;
      generationId: string;
      provider: string;
      attemptNumber?: number;
      providerAccountRef?: string | null;
      endpoint?: string | null;
      submissionStatus?: string;
      providerStatus?: string;
    }) => {
      if (!ownedGeneration(userId, generationId)) {
        throw new Error(`Generation not found: ${generationId}`);
      }
      const number = attemptNumber ?? 1;
      const existing = [...attempts.values()].find(
        (row) =>
          row.generation_id === generationId && row.attempt_number === number
      );
      if (existing) return { ...existing };
      const nowIso = new Date().toISOString();
      const attempt: GenerationAttemptRecord = {
        id: newId(),
        generation_id: generationId,
        attempt_number: number,
        provider,
        provider_account_ref: providerAccountRef ?? null,
        provider_request_id: null,
        provider_execution_id: null,
        gateway_request_id: null,
        endpoint: endpoint ?? null,
        input_fingerprint: null,
        submission_status: submissionStatus ?? "submitted",
        provider_status: providerStatus ?? "succeeded",
        raw_result_ref: null,
        lease_owner: null,
        lease_expires_at: null,
        lease_version: 0,
        next_check_at: null,
        check_attempts: 0,
        last_error: null,
        cancel_requested_at: null,
        created_at: nowIso,
        updated_at: nowIso
      };
      attempts.set(attempt.id, attempt);
      return { ...attempt };
    },
    trackGenerationAttachment: unused("trackGenerationAttachment"),
    transitionGenerationAttachment: unused("transitionGenerationAttachment"),
    createGenerationRecord: unused("createGenerationRecord"),
    updateGenerationRecord: unused("updateGenerationRecord"),
    listGenerationsByRequestIds: unused("listGenerationsByRequestIds"),
    requestGenerationCancellation: unused("requestGenerationCancellation")
  };

  return { port, generations, attempts, outputs, assets };
}
