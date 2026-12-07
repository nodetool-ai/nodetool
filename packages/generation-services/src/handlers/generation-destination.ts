/**
 * The link between a generation and the place its media goes, such as a
 * timeline clip: the rows the durable lifecycle writes for a fal call, for
 * every generation.
 *
 * - The producer records the destination once the run completed
 *   ({@link recordGenerationDestination}): the first attempt, one output for
 *   each asset and one `pending` attachment for each output.
 * - The destination marks what became of the take
 *   ({@link attachGeneration}): `attached` when the timeline added it to the
 *   clip, and `selected` for the take the clip plays.
 *
 * A store that lacks one of the methods records nothing.
 */
import { z } from "zod";

import type {
  GenerationAttachmentRecord,
  GenerationAttachmentStatus,
  GenerationRecord,
  GenerationRequest,
  ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";

import { optionalStoreMethods } from "../store.js";

type Port = ProcessingContextModelInterfaces;
export type GenerationDestination = NonNullable<GenerationRequest["destination"]>;

/** The worker that holds an attempt lease while it saves the outputs of a finished call. */
const RECORDER = "generation-destination";
const LEASE_MS = 60_000;

const RECORD_METHODS = [
  "getGeneration",
  "recordGenerationAttempt",
  "recordGenerationOutput",
  "listGenerationOutputs",
  "claimAttemptLease",
  "renewAttemptLease",
  "saveGenerationOutput",
  "trackGenerationAttachment"
] as const;

const ATTACH_METHODS = [
  ...RECORD_METHODS,
  "listGenerationsByRequestIds",
  "listGenerationAttachments",
  "transitionGenerationAttachment"
] as const;

type RecordStore = Required<Pick<Port, (typeof RECORD_METHODS)[number]>>;

const ATTACHMENT_STATUSES: ReadonlySet<string> = new Set<GenerationAttachmentStatus>([
  "pending",
  "attached",
  "ready",
  "superseded",
  "target_deleted",
  "retrying"
]);

/** The stored status of an attachment, read back as the port's type. */
function attachmentStatus(attachment: GenerationAttachmentRecord): GenerationAttachmentStatus {
  if (!ATTACHMENT_STATUSES.has(attachment.status)) {
    throw new Error(`Unknown attachment status ${attachment.status}`);
  }
  // SAFETY: the set above holds exactly the members of the type.
  return attachment.status as GenerationAttachmentStatus;
}

/** What a generate request names as the place of its media. */
export interface DestinationSource {
  mode: string;
  destination?: GenerationDestination;
  sourceContext?: { sequenceId: string; clipId: string };
  timelineContext?: { sequenceId: string; targetClipId?: string };
}

/**
 * The destination of a generate request: the one it names, else the clip a
 * timeline video edit replaces, else the clip `timeline_context` targets.
 */
export function destinationOf(req: DestinationSource): GenerationDestination | undefined {
  if (req.destination) return req.destination;
  const clipEdit = req.mode === "video_edit" ? req.sourceContext : undefined;
  if (clipEdit) {
    return {
      document_id: clipEdit.sequenceId,
      target_type: "timeline_clip",
      target_id: clipEdit.clipId,
      selected: false
    };
  }
  const timeline = req.timelineContext;
  if (timeline?.targetClipId) {
    return {
      document_id: timeline.sequenceId,
      target_type: "timeline_clip",
      target_id: timeline.targetClipId,
      selected: false
    };
  }
  return undefined;
}

/**
 * Save one ready output for each asset of a generation the durable
 * lifecycle does not own, under the lease of its first attempt. Answers
 * false when another worker holds that lease.
 */
async function saveLedgerOutputs(
  store: RecordStore,
  userId: string,
  generationId: string,
  attemptId: string,
  assetIds: readonly string[]
): Promise<boolean> {
  const now = Date.now();
  const lease = await store.claimAttemptLease({
    userId,
    id: attemptId,
    workerId: RECORDER,
    now: new Date(now).toISOString(),
    expiresAt: new Date(now + LEASE_MS).toISOString()
  });
  if (!lease.ok) return false;
  const fence = { attemptId, workerId: RECORDER, leaseVersion: lease.row.lease_version };
  try {
    for (const [index, assetId] of assetIds.entries()) {
      const output = await store.recordGenerationOutput({
        userId,
        generationId,
        attemptId,
        outputKey: "media",
        outputIndex: index,
        outputType: "media"
      });
      if (output.status === "ready") continue;
      await store.saveGenerationOutput({
        userId,
        id: output.id,
        state: { status: "ready", asset_id: assetId },
        fence
      });
    }
  } finally {
    // An expiry of now frees the lease for the next writer.
    await store.renewAttemptLease({
      userId,
      id: attemptId,
      workerId: RECORDER,
      leaseVersion: fence.leaseVersion,
      expiresAt: new Date().toISOString()
    });
  }
  return true;
}

async function recordFor(
  store: RecordStore,
  userId: string,
  row: GenerationRecord,
  destination: GenerationDestination,
  fallbackAssetIds: readonly string[]
): Promise<GenerationAttachmentRecord[]> {
  if (row.status !== "completed") return [];
  const attempt = await store.recordGenerationAttempt({
    userId,
    generationId: row.id,
    provider: row.provider
  });
  let outputs = await store.listGenerationOutputs({ userId, attemptId: attempt.id });
  if (row.lifecycle_owner !== "durable" && !outputs.some((output) => output.status === "ready")) {
    const assetIds = row.asset_ids?.length ? row.asset_ids : fallbackAssetIds;
    if (assetIds.length === 0) return [];
    if (!(await saveLedgerOutputs(store, userId, row.id, attempt.id, assetIds))) return [];
    outputs = await store.listGenerationOutputs({ userId, attemptId: attempt.id });
  }
  // A durable call's outputs come from its terminal hook. Until they are
  // ready, recovery tracks the attachment from the generation's metadata.
  const attachments: GenerationAttachmentRecord[] = [];
  for (const output of outputs) {
    if (output.status !== "ready" || !output.asset_id) continue;
    attachments.push(
      await store.trackGenerationAttachment({
        userId,
        generationId: row.id,
        outputId: output.id,
        targetType: destination.target_type,
        targetId: destination.target_id,
        selected: destination.selected ?? false
      })
    );
  }
  return attachments;
}

/**
 * Record that a finished generation's media goes to `destination`: its first
 * attempt, a ready output for each asset and a `pending` attachment for each
 * output. A repeat writes nothing new. `fallbackAssetIds` are the assets of
 * the call when the row names none. Answers the attachments, and none when
 * the store lacks a method or the generation has not completed.
 */
export async function recordGenerationDestination(
  store: Port,
  userId: string,
  generationId: string,
  destination: GenerationDestination,
  fallbackAssetIds: readonly string[] = []
): Promise<GenerationAttachmentRecord[]> {
  const methods = optionalStoreMethods(store, RECORD_METHODS);
  if (!methods) return [];
  const row = await methods.getGeneration({ userId, id: generationId });
  if (!row) return [];
  return recordFor(methods, userId, row, destination, fallbackAssetIds);
}

/** The payload of an `attach_generation` command. */
export const attachGenerationDataSchema = z.object({
  target_type: z.string().min(1),
  target_id: z.string().min(1),
  generation_id: z.string().min(1).optional(),
  request_id: z.string().min(1).optional(),
  selected: z.boolean().optional()
});
export type AttachGenerationData = z.infer<typeof attachGenerationDataSchema>;

/** Parse an `attach_generation` payload. Throws when it is invalid. */
export function parseAttachGenerationData(data: Record<string, unknown>): AttachGenerationRequest {
  const parsed = attachGenerationDataSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(`Invalid attach_generation data: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
  }
  const { target_type, target_id, generation_id, request_id, selected } = parsed.data;
  return {
    targetType: target_type,
    targetId: target_id,
    ...(generation_id !== undefined && { generationId: generation_id }),
    ...(request_id !== undefined && { requestId: request_id }),
    ...(selected !== undefined && { selected })
  };
}

/** An `attach_generation` request. */
export interface AttachGenerationRequest {
  targetType: string;
  targetId: string;
  /** The generation of the take. With neither id, the request clears the selection of the target. */
  generationId?: string;
  /** The RPC request id of the take, when the caller has no generation id. Its newest generation wins. */
  requestId?: string;
  /** True when the take is the one the target plays. Every other take of the target loses the selection. */
  selected?: boolean;
}

export interface AttachGenerationResult {
  generation_id: string | null;
  attachments: Array<{ id: string; generation_id: string; status: string; selected: boolean }>;
}

function attachmentSummary(attachment: GenerationAttachmentRecord) {
  return {
    id: attachment.id,
    generation_id: attachment.generation_id,
    status: attachment.status,
    selected: attachment.selected
  };
}

async function generationOf(
  store: Required<Pick<Port, "getGeneration" | "listGenerationsByRequestIds">>,
  userId: string,
  req: AttachGenerationRequest
): Promise<GenerationRecord | null> {
  if (req.generationId) return store.getGeneration({ userId, id: req.generationId });
  if (!req.requestId) return null;
  const [newest] = await store.listGenerationsByRequestIds({ userId, requestIds: [req.requestId] });
  return newest ?? null;
}

/**
 * Answer `attach_generation`: the destination records what became of a take.
 * It records the rows of an older generation first, marks its attachments
 * `attached` with `selected`, and when `selected` is true clears the
 * selection of every other take of the target. Throws when the store lacks
 * a method or the user has no such generation.
 */
export async function attachGeneration(
  store: Port,
  userId: string,
  req: AttachGenerationRequest
): Promise<AttachGenerationResult> {
  const methods = optionalStoreMethods(store, ATTACH_METHODS);
  if (!methods) throw new Error("The store cannot attach generations");
  const named = Boolean(req.generationId || req.requestId);
  const row = named ? await generationOf(methods, userId, req) : null;
  if (named && !row) throw new Error("Generation not found");
  const selected = row ? (req.selected ?? false) : false;

  const marked: GenerationAttachmentRecord[] = [];
  if (row) {
    const destination: GenerationDestination = {
      document_id: row.document_id,
      target_type: req.targetType,
      target_id: req.targetId,
      selected
    };
    const attachments = await recordFor(methods, userId, row, destination, []);
    if (attachments.length === 0) throw new Error("The generation has no media to attach");
    for (const attachment of attachments) {
      const moved = await methods.transitionGenerationAttachment({
        userId,
        id: attachment.id,
        change: { status: "attached", selected, error: null },
        fence: null
      });
      if (moved.ok) marked.push(moved.row);
    }
  }

  if (selected || !row) {
    const own = new Set(marked.map((attachment) => attachment.id));
    const others = await methods.listGenerationAttachments({
      userId,
      targetType: req.targetType,
      targetId: req.targetId
    });
    for (const other of others) {
      if (own.has(other.id) || !other.selected) continue;
      await methods.transitionGenerationAttachment({
        userId,
        id: other.id,
        change: { status: attachmentStatus(other), selected: false },
        fence: null
      });
    }
  }
  return { generation_id: row?.id ?? null, attachments: marked.map(attachmentSummary) };
}
