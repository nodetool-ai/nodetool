/**
 * The Drizzle side of the store port's durable generation, asset-source,
 * timeline and key methods (docs/plans/native-apps/sidecar.md, section 3.4).
 * The daemon side of the same methods is `packages/daemon-store`. Each
 * method's contract and its daemon mapping are on the port, in
 * `@nodetool-ai/runtime-core`.
 *
 * Ownership: a read, a lease claim and a write that holds no lease check the
 * user against the generation row. A write under a lease is scoped by that
 * lease, since only the worker whose claim passed the check holds it.
 */
// `saveProjectAsset` resolves the project folder through the server's
// resolver, which loading this module installs.
import "../lib/workflow-workspace.js";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  GenerationAttachment,
  GenerationAttempt,
  GenerationOutput,
  Prediction,
  TimelineSequence,
  getSecret,
  type Asset
} from "@nodetool-ai/models";
import type {
  AssetFromFileParams,
  AssetInfoEntry,
  GenerationAttachmentRecord,
  GenerationAttemptRecord,
  GenerationOutputRecord,
  GenerationRecord,
  ProcessingContextModelInterfaces,
  StagedAssetImportResult,
  WriteRefusal
} from "@nodetool-ai/runtime";
import { getMaxLocalUploadBytes, UploadTooLargeError } from "@nodetool-ai/storage";
import { saveProjectAsset } from "@nodetool-ai/asset-services/project-asset";

type GenerationModelInterfaces = Pick<
  ProcessingContextModelInterfaces,
  | "acceptGeneration"
  | "getGeneration"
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
  | "createAssetFromFile"
  | "createAssetFromStream"
  | "importStagedAsset"
  | "loadTimelineDocument"
  | "saveTimelineDocument"
  | "getSecret"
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
    completed_at: row.completed_at ?? null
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

function assetInfo(asset: Asset): AssetInfoEntry {
  return {
    id: asset.id,
    content_type: asset.content_type,
    name: asset.name,
    metadata: asset.metadata ?? null,
    workspace_path: asset.workspace_path ?? null
  };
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

/** A failed conditional write: `conflict` when the user's row exists. */
async function refusalFor(found: Promise<unknown>): Promise<WriteRefusal> {
  return refused((await found) ? "conflict" : "not_found");
}

/**
 * Pass the chunks of `source` through, and stop with an
 * {@link UploadTooLargeError} once they pass the local upload limit, so an
 * oversized stream fills no disk past the limit.
 */
async function* boundedChunks(
  source: AsyncIterable<Uint8Array>,
  name: string
): AsyncGenerator<Uint8Array> {
  const max = getMaxLocalUploadBytes();
  let total = 0;
  for await (const chunk of source) {
    total += chunk.byteLength;
    if (total > max) {
      throw new UploadTooLargeError(
        `Asset "${name}" exceeds maximum size: more than ${max} bytes ` +
          `(set NODETOOL_MAX_UPLOAD_BYTES to raise the limit)`,
        total,
        max
      );
    }
    yield chunk;
  }
}

/**
 * Save a local file as an asset in its project folder. The folder copies the
 * file with a bounded streaming copy, and the caller keeps the file.
 */
async function assetFromFile(args: AssetFromFileParams): Promise<AssetInfoEntry> {
  const asset = await saveProjectAsset({
    projectId: args.projectId,
    userId: args.userId,
    name: args.name,
    contentType: args.contentType,
    provenance: {
      workflow_id: args.workflowId ?? null,
      node_id: args.nodeId ?? null,
      job_id: args.jobId ?? null
    },
    // No explicit parent means the user's home folder, as `createAsset` and
    // the upload path default it.
    parentId: args.parentId ?? args.userId,
    metadata:
      args.metadata && Object.keys(args.metadata).length > 0
        ? args.metadata
        : null,
    localPath: args.filePath
  });
  return assetInfo(asset);
}

export function generationModelInterfaces(): GenerationModelInterfaces {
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
      (await Prediction.renewGenerationLease(id, workerId, leaseVersion, expiresAt))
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
        providerRequestId
      ))
        ? { ok: true }
        : refusalFor(ownedGeneration(userId, id)),
    transitionGeneration: async ({ userId, id, workerId, leaseVersion, set }) => {
      const row = await Prediction.transitionDurable(
        id,
        workerId,
        leaseVersion,
        set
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
      (await GenerationAttempt.renewLease(id, workerId, leaseVersion, expiresAt))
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
        providerRequestId
      ))
        ? { ok: true }
        : refusalFor(ownedAttempt(userId, id)),
    transitionAttempt: async ({ userId, id, workerId, leaseVersion, set }) => {
      const row = await GenerationAttempt.transition(
        id,
        workerId,
        leaseVersion,
        set
      );
      return row
        ? { ok: true, row: attemptRecord(row) }
        : refusalFor(ownedAttempt(userId, id));
    },
    listDueGenerationAttempts: async ({ userId, now, limit }) => {
      const due = await GenerationAttempt.recoverable(now, limit);
      if (userId === null) return due.map(attemptRecord);
      // The due query reads attempts, which carry no owner. Each generation
      // is read once, however many of its attempts are due.
      const owned = new Map<string, boolean>();
      const mine: GenerationAttempt[] = [];
      for (const attempt of due) {
        let isMine = owned.get(attempt.generation_id);
        if (isMine === undefined) {
          isMine = (await ownedGeneration(userId, attempt.generation_id)) !== null;
          owned.set(attempt.generation_id, isMine);
        }
        if (isMine) mine.push(attempt);
      }
      return mine.map(attemptRecord);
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
      const saved = await GenerationOutput.transition(id, state, fence);
      return saved
        ? { ok: true, row: outputRecord(saved) }
        : refusalFor(ownedOutput(userId, id));
    },
    confirmGenerationOutput: async ({ userId, id, assetId, storageKey, fence }) => {
      const current = await ownedOutput(userId, id);
      if (!current) return refused("not_found");
      if (current.attempt_id !== fence.attemptId) return refused("conflict");
      if (current.status === "ready") {
        // A replayed confirm of the same import changes nothing.
        return current.asset_id === assetId
          ? { ok: true, row: outputRecord(current) }
          : refused("conflict");
      }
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
        fence
      );
      return confirmed
        ? { ok: true, row: outputRecord(confirmed) }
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
      const row = await GenerationAttachment.transition(id, change, fence);
      return row
        ? { ok: true, row: attachmentRecord(row) }
        : refusalFor(ownedAttachment(userId, id));
    },
    createAssetFromFile: assetFromFile,
    createAssetFromStream: async (args) => {
      // Drizzle stages nothing, so `onStaged` never runs and the output's
      // `pending_import` stays null. The bytes go to a scratch file chunk by
      // chunk, and the project folder copies that file the same way.
      const dir = await mkdtemp(join(tmpdir(), "nodetool-asset-stream-"));
      try {
        const filePath = join(dir, "bytes");
        const chunks = boundedChunks(args.stream, args.name);
        const file = createWriteStream(filePath, { flags: "wx" });
        if (args.signal) await pipeline(chunks, file, { signal: args.signal });
        else await pipeline(chunks, file);
        return await assetFromFile({
          userId: args.userId,
          projectId: args.projectId,
          workflowId: args.workflowId,
          jobId: args.jobId,
          nodeId: args.nodeId,
          name: args.name,
          contentType: args.contentType,
          parentId: args.parentId,
          metadata: args.metadata,
          filePath
        });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    importStagedAsset: async (): Promise<StagedAssetImportResult> => ({
      ok: false,
      error: "not_found"
    }),
    loadTimelineDocument: async ({ userId, id }) => {
      const sequence = await TimelineSequence.findById(id);
      if (!sequence || sequence.user_id !== userId) return null;
      return {
        id: sequence.id,
        projectId: sequence.project_id,
        updatedAt: sequence.updated_at,
        document: sequence.toDocument()
      };
    },
    saveTimelineDocument: async ({ userId, id, baseUpdatedAt, document, ops }) => {
      const sequence = await TimelineSequence.findById(id);
      if (!sequence || sequence.user_id !== userId) return refused("not_found");
      const saved = await TimelineSequence.updateDocumentIfUnchanged(
        id,
        baseUpdatedAt,
        document,
        ops ? { ops: [...ops] } : undefined
      );
      return saved
        ? { ok: true, updatedAt: saved.updated_at }
        : refused("conflict");
    },
    getSecret: ({ userId, key }) => getSecret(key, userId)
  };
}
