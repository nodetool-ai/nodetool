/**
 * The bodies of the generation commands, on the store port:
 * `lookup_generations`, `cancel_generation`, and the payload parsers of
 * `generate_text`, `generate_media` and `transcribe_audio`. A host keeps the
 * reply envelope, the detached task and the abort of a call still running
 * on its connection.
 */
import {
  generateMediaDataSchema,
  musicGenerationRequestSchema
} from "@nodetool-ai/protocol";
import type {
  GenerationRecord,
  MessageContent,
  ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";

import { cancelGeneration, publicGenerationStatus } from "../cancel.js";
import type {
  DirectMediaGenerationRequest,
  DirectMediaSourceContext,
  DirectTextContent,
  DirectTextGenerationRequest
} from "./direct-generation.js";
import { requireStoreMethods } from "./store-methods.js";
import {
  isNonEmptyString,
  isNumber,
  isRecord,
  isString
} from "./wire-values.js";

/** Provider and model a command that names neither falls back to. */
export interface GenerationCommandDefaults {
  provider: string;
  model: string;
}

function lifecycleError(row: GenerationRecord, key: string): string | null {
  const value = row.metadata?.[key];
  return isString(value) ? value : null;
}

function durableLifecycleFields(row: GenerationRecord): Record<string, unknown> {
  if (row.lifecycle_owner !== "durable") return {};
  return {
    submission_status: row.submission_status,
    provider_status: row.provider_status,
    output_status: row.output_status,
    attachment_status: row.attachment_status,
    submission_error: lifecycleError(row, "submission_error"),
    provider_error: lifecycleError(row, "provider_error"),
    output_error: lifecycleError(row, "output_error"),
    attachment_error: lifecycleError(row, "attachment_error")
  };
}

/** The store method `lookup_generations` reads. */
function requestIdReader(
  store: ProcessingContextModelInterfaces
): NonNullable<ProcessingContextModelInterfaces["listGenerationsByRequestIds"]> {
  return requireStoreMethods(
    store,
    ["listGenerationsByRequestIds"],
    "list generations by request id"
  ).listGenerationsByRequestIds;
}

/**
 * Answer `lookup_generations`: what became of each RPC request id the client
 * persisted before its socket died. Only the caller's own rows, and only the
 * ids it named. An id with no row comes back absent, which the client reads
 * as "still unknown" rather than as a failure.
 */
export async function lookupGenerations(
  store: ProcessingContextModelInterfaces,
  userId: string,
  requestIds: readonly string[]
): Promise<{ generations: Array<Record<string, unknown>> }> {
  const rows = await requestIdReader(store)({
    userId,
    requestIds,
    includeParameters: true
  });
  // Newest first out of the query, so the first row for an id wins and a
  // retry's later row does not lose to the attempt it replaced.
  const seen = new Set<string>();
  const generations: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const id = row.request_id;
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const parameters = row.parameters ?? null;
    const referenceFields: {
      media_edit_references?: unknown;
      music_takes?: unknown;
      timing?: unknown;
      music_status?: unknown;
    } = {};
    if (parameters?.media_edit_references) {
      referenceFields.media_edit_references = parameters.media_edit_references;
    }
    // Music mode takes and timing (MUSIC-MODE.md section 10), and while the
    // row runs, whether the backend has started the job.
    if (parameters?.music_takes) {
      referenceFields.music_takes = parameters.music_takes;
      referenceFields.timing = parameters.timing;
    }
    if (row.status === "running" && parameters?.music_status) {
      referenceFields.music_status = parameters.music_status;
    }
    generations.push({
      request_id: id,
      generation_id: row.id,
      status: publicGenerationStatus(row),
      asset_ids: row.asset_ids ?? [],
      error: row.error ?? null,
      ...referenceFields,
      ...durableLifecycleFields(row)
    });
  }
  return { generations };
}

/**
 * Cancel every generation row the RPC request ids opened, the way the
 * `cancel_generation` capability cancels one. It also reaches a call started
 * on a connection that has since gone.
 */
export async function cancelGenerationsByRequestIds(
  store: ProcessingContextModelInterfaces,
  userId: string,
  requestIds: readonly string[]
): Promise<Array<{ request_id: string | null; generation_id: string; status: string }>> {
  const rows = await requestIdReader(store)({ userId, requestIds });
  if (rows.length === 0) return [];
  const generations = requireStoreMethods(
    store,
    ["getGeneration", "requestGenerationCancellation", "updateGenerationRecord"],
    "cancel generations"
  );
  const out: Array<{ request_id: string | null; generation_id: string; status: string }> = [];
  for (const row of rows) {
    const outcome = await cancelGeneration(generations, userId, row.id);
    out.push({
      request_id: row.request_id,
      generation_id: row.id,
      status: outcome.status
    });
  }
  return out;
}

/** The request ids of a `lookup_generations` or `cancel_generation` payload. */
export function requestIdsOf(
  data: Record<string, unknown>,
  options: { distinct?: boolean } = {}
): string[] {
  if (!Array.isArray(data.request_ids)) return [];
  if (!options.distinct) return data.request_ids.filter(isString);
  return [...new Set(data.request_ids.filter(isNonEmptyString))];
}

/** Parse a `generate_text` payload. */
export function parseGenerateTextData(
  data: Record<string, unknown>,
  defaults: GenerationCommandDefaults
): DirectTextGenerationRequest {
  const provider = String(data.provider ?? defaults.provider);
  const model = String(data.model ?? defaults.model);
  const rawMessages = Array.isArray(data.messages) ? data.messages : [];
  // Content travels as a string or as content blocks. The blocks are how a
  // caller sends a picture to look at — the storyboard's "Add your own style"
  // reads reference images this way — and the providers take the same shape
  // here as they do from a chat turn.
  const messages: Array<{ role: string; content: DirectTextContent }> =
    rawMessages.length > 0
      ? rawMessages.map((m) => {
          const msg = isRecord(m) ? m : {};
          return {
            role: isString(msg.role) ? msg.role : "user",
            content: isString(msg.content)
              ? msg.content
              : Array.isArray(msg.content)
                ? (msg.content as MessageContent[])
                : ""
          };
        })
      : [];
  const system = isString(data.system) ? data.system.trim() : "";
  if (messages.length === 0) {
    const prompt = isString(data.prompt) ? data.prompt : "";
    if (system) messages.push({ role: "system", content: system });
    if (prompt.trim()) messages.push({ role: "user", content: prompt });
  } else if (system && messages[0]?.role !== "system") {
    messages.unshift({ role: "system", content: system });
  }
  const schema = isRecord(data.schema) ? data.schema : undefined;
  const maxTokens = data.max_tokens;
  return {
    provider,
    model,
    messages,
    // The command schema admits only a positive integer. The spend estimate
    // multiplies by this value, so it is narrowed here too.
    maxTokens:
      typeof maxTokens === "number" &&
      Number.isSafeInteger(maxTokens) &&
      maxTokens > 0
        ? maxTokens
        : undefined,
    schema,
    schemaName: isString(data.schema_name) ? data.schema_name : "result",
    schemaDescription: isString(data.schema_description)
      ? data.schema_description
      : "Answer with the requested structure."
  };
}

const referenceMediaDataSchema = generateMediaDataSchema.pick({
  audio_asset_id: true,
  person_consent: true,
  preset_ids: true,
  timeline_context: true,
  capability: true,
  reference_asset_ids: true,
  entity_ids: true,
  reference_images: true,
  reference_videos: true,
  use_reference_video_audio: true
});

const MEDIA_MODES = new Set<DirectMediaGenerationRequest["mode"]>([
  "image",
  "image_edit",
  "inpaint",
  "upscale",
  "outpaint",
  "svg_layering",
  "video",
  "audio_to_video",
  "video_edit",
  "video_extend",
  "audio",
  "music"
]);

function mediaMode(raw: unknown): DirectMediaGenerationRequest["mode"] {
  return typeof raw === "string" &&
    MEDIA_MODES.has(raw as DirectMediaGenerationRequest["mode"])
    ? (raw as DirectMediaGenerationRequest["mode"])
    : "image";
}

function optionalString(value: unknown): string | undefined {
  return isString(value) ? value : undefined;
}

function optionalNonEmptyTrimmedString(value: unknown): string | undefined {
  if (!isString(value)) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return isNumber(value) ? value : undefined;
}

function sourceContextOf(raw: unknown): DirectMediaSourceContext | undefined {
  if (
    !isRecord(raw) ||
    !isString(raw.sequence_id) ||
    !isString(raw.clip_id) ||
    !isString(raw.source_asset_id) ||
    !isNumber(raw.source_start_ms) ||
    !isNumber(raw.source_end_ms) ||
    !isNumber(raw.timeline_start_ms) ||
    !isNumber(raw.timeline_duration_ms) ||
    !isNumber(raw.speed_multiplier)
  ) {
    return undefined;
  }
  const context: DirectMediaSourceContext = {
    sequenceId: raw.sequence_id,
    clipId: raw.clip_id,
    sourceAssetId: raw.source_asset_id,
    sourceStartMs: raw.source_start_ms,
    sourceEndMs: raw.source_end_ms,
    timelineStartMs: raw.timeline_start_ms,
    timelineDurationMs: raw.timeline_duration_ms,
    speedMultiplier: raw.speed_multiplier
  };
  if (isString(raw.source_take_id)) {
    context.sourceTakeId = raw.source_take_id;
  }
  return context;
}

/**
 * Parse a `generate_media` payload. Throws on a reference or music object
 * the command schema refuses. The caller adds the request id and the abort
 * signal.
 */
export function parseGenerateMediaData(
  data: Record<string, unknown>,
  defaults: GenerationCommandDefaults
): Omit<DirectMediaGenerationRequest, "requestId" | "signal"> {
  const rawPadding = isRecord(data.padding) ? data.padding : undefined;
  const references = referenceMediaDataSchema.parse(data);
  const music =
    data.music === undefined
      ? undefined
      : musicGenerationRequestSchema.parse(data.music);
  return {
    mode: mediaMode(data.mode),
    provider: String(data.provider ?? defaults.provider),
    model: String(data.model ?? defaults.model),
    prompt: String(data.prompt ?? ""),
    sourceAssetId: optionalString(data.source_asset_id),
    audioAssetId: references.audio_asset_id,
    personConsent: references.person_consent,
    maskAssetId: optionalString(data.mask_asset_id),
    width: optionalNumber(data.width),
    height: optionalNumber(data.height),
    aspectRatio: optionalString(data.aspect_ratio),
    resolution: optionalString(data.resolution),
    strength: optionalNumber(data.strength),
    numInferenceSteps: optionalNumber(data.num_inference_steps),
    seed: optionalNumber(data.seed),
    scale: optionalNumber(data.scale),
    padding: rawPadding
      ? {
          left: optionalNumber(rawPadding.left),
          right: optionalNumber(rawPadding.right),
          top: optionalNumber(rawPadding.top),
          bottom: optionalNumber(rawPadding.bottom)
        }
      : undefined,
    durationSeconds: optionalNumber(data.duration),
    extensionMode:
      data.extension_mode === "start" || data.extension_mode === "end"
        ? data.extension_mode
        : undefined,
    variations: optionalNumber(data.variations),
    voice: optionalString(data.voice),
    speed: optionalNumber(data.speed),
    language: optionalString(data.language),
    instructions: optionalString(data.instructions),
    audioFormat: optionalString(data.audio_format),
    music,
    presetIds: references.preset_ids,
    capability: references.capability,
    referenceAssetIds: references.reference_asset_ids,
    entityIds: references.entity_ids,
    referenceImages: references.reference_images,
    referenceVideos: references.reference_videos,
    useReferenceVideoAudio: references.use_reference_video_audio,
    projectId: optionalString(data.project_id),
    threadId: isNonEmptyString(data.thread_id) ? data.thread_id : undefined,
    batchId: optionalNonEmptyTrimmedString(data.batch_id),
    storyboardId: optionalNonEmptyTrimmedString(data.storyboard_id),
    sourceContext: sourceContextOf(data.source_context),
    timelineContext: references.timeline_context
      ? {
          sequenceId: references.timeline_context.sequence_id,
          sourceClipId: references.timeline_context.source_clip_id,
          targetClipId: references.timeline_context.target_clip_id
        }
      : undefined
  };
}

/** Parse a `transcribe_audio` payload. */
export function parseTranscribeAudioData(
  data: Record<string, unknown>,
  defaults: GenerationCommandDefaults
): { provider: string; model: string; assetId: string; language?: string } {
  return {
    provider: String(data.provider ?? defaults.provider),
    model: String(data.model ?? defaults.model),
    assetId: isString(data.asset_id) ? data.asset_id : "",
    language: optionalString(data.language)
  };
}
