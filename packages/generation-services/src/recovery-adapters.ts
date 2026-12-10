/**
 * The host half of durable fal recovery, on the store port: the queue a
 * recovered attempt is read through, the finalizer that streams a saved
 * output into an asset, and the attachers that put that asset on its
 * timeline clip or storyboard shot. The full server and the sidecar build
 * the same adapters over their own ports.
 *
 * Recovery is intentionally bounded and webhook-first. The queue adapter is
 * created only after a durable attempt identifies its owning user's key, so a
 * restart never guesses credentials or replays a paid POST.
 */
import { z } from "zod";
import {
  storyboardRenderProvenance,
  storyboardRenderVersion,
  type Shot
} from "@nodetool-ai/protocol";
import {
  createFalQueueOperations,
  fetchExternalMedia,
  type AssetInfoEntry,
  type GenerationAttachmentChange,
  type GenerationAttachmentRecord,
  type GenerationOutputRecord,
  type GenerationOutputState,
  type GenerationRecord,
  type ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime/generation";
import {
  composeGenerativeTakePatch,
  createMediaEditRequest,
  createMediaEditSourceContext,
  ensureBaselineTake
} from "@nodetool-ai/timeline/generative";
import type { GenerationAppRunHooks } from "./app-runs.js";
import { stableGenerationOutputAssetId } from "./fal-output-decoder.js";
import {
  DurableGenerationRecoveryWorker,
  UNRESOLVED_ATTEMPT_DEADLINE_MS,
  type DurableGenerationRecoveryOptions,
  type DurableRecoveryProvider,
  type RecoveryOutputInput
} from "./recovery-worker.js";
import { generationStoreOf, type GenerationStore } from "./store.js";
import type { GenerationWebhookInbox } from "./webhook-inbox.js";

type Port = ProcessingContextModelInterfaces;

/** The port methods the recovery adapters call besides the generation ones. */
export type RecoveryAdapterPort = GenerationStore &
  Pick<
    Port,
    | "getSecret"
    | "getAssetInfo"
    | "createAssetFromStream"
    | "importStagedAsset"
    | "loadTimelineDocument"
    | "saveTimelineDocument"
    | "getStoryboard"
    | "updateStoryboard"
  >;

/** The queue of a recovered attempt, built with its owner's FAL key. */
export function createFalRecoveryQueueProvider(
  port: Pick<Port, "getSecret">,
  options: {
    /** The fetch of the queue calls. Tests point it at a fake queue. */
    readonly fetchFn?: typeof fetch;
    /** The origin of the queue calls, for a loopback fal in tests. */
    readonly origin?: string;
  } = {}
): DurableRecoveryProvider {
  return {
    queueFor: async (attempt) => {
      const expectedAccountRef = `user:${attempt.user_id}:secret:FAL_API_KEY`;
      if (attempt.provider_account_ref !== expectedAccountRef) {
        throw new Error("FAL attempt credential ownership does not match");
      }
      if (!port.getSecret) throw new Error("The store reads no secrets");
      const apiKey = await port.getSecret({
        userId: attempt.user_id,
        key: "FAL_API_KEY"
      });
      if (!apiKey) throw new Error("FAL_API_KEY is not configured");
      return createFalQueueOperations({
        apiKey,
        ...(options.fetchFn && { fetchFn: options.fetchFn }),
        ...(options.origin && { origin: options.origin })
      });
    }
  };
}

function readyState(
  asset: AssetInfoEntry,
  input: RecoveryOutputInput,
  sourceUrl: string | null
): GenerationOutputState {
  return {
    status: "ready",
    asset_id: asset.id,
    storage_key: asset.workspace_path ?? null,
    provider_ref: sourceUrl,
    raw_result: input.descriptor.rawResult
  };
}

/**
 * Save one recovered output's media as an asset. The download goes through
 * the checked fetch and streams into the store: no result is held whole in
 * memory.
 *
 * A replay makes no second asset:
 * - A daemon store stages the bytes and calls `onStaged`. The finalizer
 *   records the staged import on the output under the attempt lease before
 *   the import publishes it. A later pass imports that handle again.
 * - A Drizzle store accepts the stable output id. A later pass finds the
 *   asset by that id before it downloads anything.
 */
export function createRecoveryOutputFinalizer(
  port: RecoveryAdapterPort,
  options: {
    fetchMedia?: (url: string, init?: RequestInit) => Promise<Response>;
    downloadTimeoutMs?: number;
  } = {}
): (input: RecoveryOutputInput) => Promise<GenerationOutputState> {
  return async (input) => {
    const { generation, attempt, descriptor, output, fence } = input;
    const userId = generation.user_id;
    if (descriptor.existingAssetId) {
      return {
        status: "ready",
        asset_id: descriptor.existingAssetId,
        storage_key: descriptor.existingStorageKey ?? null,
        provider_ref: descriptor.providerRef,
        raw_result: descriptor.rawResult
      };
    }
    if (descriptor.outputType === "structured") {
      return {
        status: "ready",
        provider_ref: null,
        raw_result: descriptor.rawResult
      };
    }
    const sourceUrl = descriptor.providerRef;
    if (!sourceUrl) {
      return {
        status: "unavailable",
        error: "Provider returned no media URL",
        raw_result: descriptor.rawResult
      };
    }
    // The folder and origin of the asset, the same on a first import and
    // on a replay of its staged handle.
    const placement = {
      parentId: userId,
      workflowId: generation.workflow_id,
      jobId: generation.job_id,
      nodeId: generation.node_id || null
    };
    // A staged import of an earlier pass: publish that one again.
    if (output.pending_import && port.importStagedAsset) {
      const replay = await port.importStagedAsset({
        userId,
        handle: output.pending_import.handle,
        ...placement
      });
      if (replay.ok) return readyState(replay.asset, input, sourceUrl);
    }
    const stableId = stableGenerationOutputAssetId(
      generation.id,
      attempt.id,
      descriptor.outputKey,
      descriptor.outputIndex
    );
    if (port.getAssetInfo) {
      const existing = await port.getAssetInfo({ userId, assetId: stableId });
      if (existing) return readyState(existing, input, sourceUrl);
    }
    if (!port.createAssetFromStream) {
      throw new Error("The store cannot save a streamed asset");
    }
    const fetchInit = {
      signal: AbortSignal.timeout(options.downloadTimeoutMs ?? 60_000)
    };
    const response = options.fetchMedia
      ? await options.fetchMedia(sourceUrl, fetchInit)
      : await fetchExternalMedia(sourceUrl, fetchInit);
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      return {
        status: "retrying",
        error: response.ok
          ? "Media download returned no body"
          : `Media download returned HTTP ${response.status}`,
        provider_ref: sourceUrl,
        raw_result: descriptor.rawResult
      };
    }
    const contentType =
      response.headers.get("content-type")?.split(";", 1)[0]?.trim() ||
      "application/octet-stream";
    const asset = await port.createAssetFromStream({
      id: stableId,
      userId,
      projectId: generation.project_id,
      ...placement,
      name: `fal_${descriptor.outputKey}_${descriptor.outputIndex}`,
      contentType,
      stream: response.body as unknown as AsyncIterable<Uint8Array>,
      onStaged: async (staged) => {
        const recorded = await port.saveGenerationOutput({
          userId,
          id: output.id,
          state: {
            status: "saving",
            pending_import: staged,
            provider_ref: sourceUrl,
            raw_result: descriptor.rawResult
          },
          fence
        });
        if (!recorded.ok) {
          throw new Error(
            `The staged import could not be recorded: ${recorded.error}`
          );
        }
      }
    });
    return readyState(asset, input, sourceUrl);
  };
}

const savedMediaEdit = z.object({
  action: z.literal("video_edit"),
  modelTask: z.literal("video_to_video"),
  instruction: z.string().min(1),
  provider: z.string().min(1),
  model: z.string().min(1),
  sourceContext: z.object({
    sequenceId: z.string().min(1),
    clipId: z.string().min(1),
    sourceAssetId: z.string().min(1),
    sourceTakeId: z.string().optional(),
    sourceStartMs: z.number().finite(),
    sourceEndMs: z.number().finite(),
    timelineStartMs: z.number().finite(),
    timelineDurationMs: z.number().finite(),
    speedMultiplier: z.number().finite()
  }),
  strength: z.number().optional(),
  resolution: z.string().optional(),
  referenceAssetIds: z.array(z.string()).optional(),
  entityIds: z.array(z.string()).optional()
});

/**
 * Add a recovered media edit to its timeline clip as a take. A take of this
 * generation already on the clip is the attachment already done. Recovery
 * names its take by the generation id. A client that landed the live reply
 * names it by its request id. Both takes hold the output asset.
 * `generation` must carry its `parameters`, where the saved edit lives.
 */
export async function recoverTimelineMediaEdit(
  port: Pick<Port, "loadTimelineDocument" | "saveTimelineDocument">,
  generation: GenerationRecord,
  clipId: string,
  assetId: string
): Promise<GenerationAttachmentChange | null> {
  const parsed = savedMediaEdit.safeParse(generation.parameters?.media_edit);
  // Other native timeline operations have their own candidate contracts.
  if (!parsed.success) {
    return null;
  }
  if (!port.loadTimelineDocument || !port.saveTimelineDocument) {
    return null;
  }
  const source = createMediaEditSourceContext(parsed.data.sourceContext);
  if (
    !source.ok ||
    source.context.sequenceId !== generation.document_id ||
    source.context.clipId !== clipId
  ) {
    return {
      status: "superseded",
      error: "Saved edit source does not match its destination",
      selected: false
    };
  }
  const request = createMediaEditRequest(parsed.data);
  for (let retry = 0; retry < 3; retry++) {
    const timeline = await port.loadTimelineDocument({
      userId: generation.user_id,
      id: source.context.sequenceId
    });
    if (!timeline) {
      return { status: "target_deleted", error: "Timeline was deleted" };
    }
    const document = timeline.document;
    const clip = document.clips.find((candidate) => candidate.id === clipId);
    if (!clip) {
      return { status: "target_deleted", error: "Timeline clip was deleted" };
    }
    if (
      clip.versions?.some(
        (take) =>
          take.id === generation.id ||
          take.id === generation.request_id ||
          take.assetId === assetId
      )
    ) {
      return { status: "attached", selected: false, error: null };
    }
    const createdAt = generation.created_at ?? new Date().toISOString();
    const historicalSource = ensureBaselineTake(
      {
        ...clip,
        currentAssetId: source.context.sourceAssetId,
        durationMs: source.context.timelineDurationMs,
        inPointMs: source.context.sourceStartMs,
        outPointMs: source.context.sourceEndMs,
        speedMultiplier: source.context.speedMultiplier,
        speedBaked: false,
        timeRemap: undefined
      },
      createdAt
    );
    const existingTakeIds = new Set(
      (clip.versions ?? []).map((take) => take.id)
    );
    const versions = historicalSource.versions?.map((take) => {
      if (!existingTakeIds.has(take.id) && source.context.sourceTakeId) {
        return { ...take, id: source.context.sourceTakeId };
      }
      return take;
    });
    const next = composeGenerativeTakePatch({ ...clip, versions }, "restyle", {
      assetId,
      jobId: generation.id,
      createdAt,
      provider: request.provider,
      model: request.model,
      prompt: request.instruction,
      durationMs: source.context.timelineDurationMs,
      mediaEdit: request
    });
    const saved = await port.saveTimelineDocument({
      userId: generation.user_id,
      id: timeline.id,
      baseUpdatedAt: timeline.updatedAt,
      document: {
        ...document,
        clips: document.clips.map((candidate) =>
          candidate.id === clipId ? next : candidate
        )
      },
      ops: [
        {
          tool: "ui_timeline_generatively_edit_clip",
          input: { clip_id: clipId }
        }
      ]
    });
    if (saved.ok) {
      return { status: "attached", selected: false, error: null };
    }
    if (saved.error === "not_found") {
      return { status: "target_deleted", error: "Timeline was deleted" };
    }
  }
  return {
    status: "retrying",
    error: "Timeline changed while attaching recovered candidate"
  };
}

/** One attachment result, so the write path and the already-written path
 * cannot disagree about what "attached" means. */
function attachmentOutcome(
  intendedSelection: boolean,
  appliedSelection: boolean
): GenerationAttachmentChange {
  return {
    status: intendedSelection && !appliedSelection ? "superseded" : "attached",
    selected: appliedSelection,
    error: null
  };
}

const storyboardIntents = z.array(
  z.object({
    target_type: z.string(),
    target_id: z.string(),
    provenance: z.unknown().optional()
  })
);

const storyboardRecord = z.object({
  updatedAt: z.string().min(1),
  document: z.object({ shots: z.array(z.object({ id: z.string() }).passthrough()) }).passthrough()
});

/** Put a recovered keyframe or clip on its storyboard shot as a version. */
export async function attachStoryboardOutput(
  port: Pick<Port, "getStoryboard" | "updateStoryboard">,
  generation: GenerationRecord,
  output: GenerationOutputRecord & { asset_id: string },
  attachment: GenerationAttachmentRecord
): Promise<GenerationAttachmentChange | null> {
  if (!port.getStoryboard || !port.updateStoryboard) return null;
  const intents = storyboardIntents.safeParse(generation.metadata?.attachments);
  const intent = intents.success
    ? intents.data.find(
        (item) =>
          item.target_type === attachment.target_type &&
          item.target_id === attachment.target_id
      )
    : undefined;
  const parsed = storyboardRenderProvenance.safeParse(intent?.provenance);
  const expectedKind =
    attachment.target_type === "storyboard_keyframe" ? "keyframe" : "clip";
  const provenance =
    parsed.success && parsed.data.render_inputs.kind === expectedKind
      ? parsed.data
      : undefined;
  const storyboardId = generation.document_id;
  if (!storyboardId) {
    return { status: "target_deleted", error: "Storyboard id is missing" };
  }
  for (let retry = 0; retry < 3; retry++) {
    const record = storyboardRecord.safeParse(
      await port.getStoryboard({ userId: generation.user_id, id: storyboardId })
    );
    if (!record.success) {
      return { status: "target_deleted", error: "Storyboard was deleted" };
    }
    const document = record.data.document as unknown as {
      shots: Shot[];
    } & Record<string, unknown>;
    const index = document.shots.findIndex(
      (shot) => shot.id === attachment.target_id
    );
    if (index < 0) {
      return { status: "target_deleted", error: "Storyboard shot was deleted" };
    }
    const shot = document.shots[index];
    const isKeyframe = attachment.target_type === "storyboard_keyframe";
    const selected = isKeyframe ? shot.keyframe : shot.clip;
    const shouldSelect =
      attachment.selected && generation.cancel_requested_at === null;
    const savedAssetIds = (
      isKeyframe
        ? (shot.keyframe_versions ?? (shot.keyframe ? [shot.keyframe] : []))
        : (shot.clip_versions ?? (shot.clip ? [shot.clip] : []))
    ).map((version) => version.asset_id);
    if (
      savedAssetIds.includes(output.asset_id) &&
      (!shouldSelect || Boolean(selected))
    ) {
      // The live render already wrote this asset into the shot. Writing the
      // identical document again would only lose someone else's edit to the
      // retry loop below.
      return attachmentOutcome(
        attachment.selected,
        shouldSelect && (!selected || selected.asset_id === output.asset_id)
      );
    }
    if (isKeyframe) {
      const ref = storyboardRenderVersion(
        {
          type: "image" as const,
          asset_id: output.asset_id,
          uri: `asset://${output.asset_id}`
        },
        provenance
      );
      const versions =
        shot.keyframe_versions ?? (shot.keyframe ? [shot.keyframe] : []);
      document.shots[index] = {
        ...shot,
        keyframe: shouldSelect ? (shot.keyframe ?? ref) : shot.keyframe,
        keyframe_versions: versions.some(
          (version) => version.asset_id === output.asset_id
        )
          ? versions
          : [...versions, ref],
        status: shouldSelect && !shot.keyframe ? "keyframe_ready" : shot.status
      };
    } else {
      const ref = storyboardRenderVersion(
        {
          type: "video" as const,
          asset_id: output.asset_id,
          uri: `asset://${output.asset_id}`
        },
        provenance
      );
      const versions = shot.clip_versions ?? (shot.clip ? [shot.clip] : []);
      document.shots[index] = {
        ...shot,
        clip: shouldSelect ? (shot.clip ?? ref) : shot.clip,
        clip_versions: versions.some(
          (version) => version.asset_id === output.asset_id
        )
          ? versions
          : [...versions, ref],
        status: shouldSelect && !shot.clip ? "rendered" : shot.status
      };
    }
    const updated = await port.updateStoryboard({
      userId: generation.user_id,
      id: storyboardId,
      document,
      baseUpdatedAt: record.data.updatedAt,
      ops: [{ tool: "update_shot", input: { id: attachment.target_id } }]
    });
    if (updated) {
      return attachmentOutcome(
        attachment.selected,
        shouldSelect && (!selected || selected.asset_id === output.asset_id)
      );
    }
  }
  return {
    status: "retrying",
    error: "Storyboard changed while attaching recovered output"
  };
}

/**
 * What became of a take for a timeline clip that is not a media edit, such
 * as a text-to-image take for a draft clip. Its client adds the take itself
 * (generation-destination.ts), so recovery only reads the clip. A take of
 * this generation on the clip is the attachment done, selected while the
 * clip plays its asset. A take that does not land within
 * {@link UNRESOLVED_ATTEMPT_DEADLINE_MS} is superseded, so recovery stops
 * checking it.
 */
export async function recoverTimelineTake(
  port: Pick<Port, "loadTimelineDocument">,
  generation: GenerationRecord,
  clipId: string,
  assetId: string,
  now = Date.now()
): Promise<GenerationAttachmentChange | null> {
  if (!port.loadTimelineDocument) return null;
  if (!generation.document_id) {
    return { status: "superseded", error: "The take names no timeline", selected: false };
  }
  const timeline = await port.loadTimelineDocument({
    userId: generation.user_id,
    id: generation.document_id
  });
  if (!timeline) {
    return { status: "target_deleted", error: "Timeline was deleted" };
  }
  const clip = timeline.document.clips.find((candidate) => candidate.id === clipId);
  if (!clip) {
    return { status: "target_deleted", error: "Timeline clip was deleted" };
  }
  const landed = clip.versions?.some(
    (take) =>
      take.id === generation.id ||
      take.id === generation.request_id ||
      take.assetId === assetId
  );
  if (landed) {
    return { status: "attached", selected: clip.currentAssetId === assetId, error: null };
  }
  const created = Date.parse(generation.created_at ?? "");
  if (Number.isFinite(created) && now - created > UNRESOLVED_ATTEMPT_DEADLINE_MS) {
    return { status: "superseded", error: "The take was not added to its clip", selected: false };
  }
  return null;
}

/** The attacher of recovered outputs: timeline clips and storyboard shots. */
export function createRecoveryAttacher(
  port: RecoveryAdapterPort
): NonNullable<DurableGenerationRecoveryOptions["attachOutput"]> {
  return async ({ generation, output, attachment }) => {
    if (!output.asset_id) {
      return {
        status: "retrying",
        error: "Saved output has no asset to attach"
      };
    }
    const saved = { ...output, asset_id: output.asset_id };
    if (attachment.target_type === "timeline_clip") {
      // Recovery reads leave out `parameters`; the saved edit lives there.
      const full =
        (await port.getGeneration({
          userId: generation.user_id,
          id: generation.id,
          includeParameters: true
        })) ?? generation;
      // A media edit carries its edit, and recovery adds its take. Any
      // other take for a clip is added by its client.
      return full.parameters?.media_edit === undefined
        ? recoverTimelineTake(port, full, attachment.target_id, saved.asset_id)
        : recoverTimelineMediaEdit(port, full, attachment.target_id, saved.asset_id);
    }
    if (
      attachment.target_type === "storyboard_keyframe" ||
      attachment.target_type === "storyboard_clip"
    ) {
      return attachStoryboardOutput(port, generation, saved, attachment);
    }
    return null;
  };
}

export interface GenerationRecoveryWorkerOptions
  extends Partial<
    Omit<DurableGenerationRecoveryOptions, "store" | "inbox" | "appRuns">
  > {
  /** The full server's stored webhook deliveries. */
  readonly inbox?: GenerationWebhookInbox;
  /** The full server's app-run bookkeeping. */
  readonly appRuns?: GenerationAppRunHooks;
}

/**
 * A recovery worker over a store port with the shared adapters: the owner's
 * FAL queue, the streaming finalizer and the clip and storyboard attachers.
 * `options` replaces any of them, as a test does with a scripted queue.
 */
export function createGenerationRecoveryWorker(
  port: ProcessingContextModelInterfaces,
  options: GenerationRecoveryWorkerOptions = {}
): DurableGenerationRecoveryWorker {
  const store = generationStoreOf(port);
  const adapterPort = port as RecoveryAdapterPort;
  return new DurableGenerationRecoveryWorker({
    provider: createFalRecoveryQueueProvider(port),
    batchSize: 25,
    attachOutput: createRecoveryAttacher(adapterPort),
    finalizeOutput: createRecoveryOutputFinalizer(adapterPort),
    ...options,
    store
  });
}
