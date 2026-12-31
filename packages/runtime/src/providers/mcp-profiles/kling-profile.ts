/**
 * Reviewed MCP service profile for Kling AI (`https://kling.ai/mcp`).
 *
 * Maps Kling's hosted MCP tools onto NodeTool's image and video generation
 * contract while enforcing exact URL matching, allowlisted tools, pure
 * pre-upload request validation, and safe ticket uploads.
 */

import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { z } from "zod";
import { sniffImageMime } from "../image-mime.js";
import {
  McpProfileRejectionError,
  type McpAccount,
  type McpCatalog,
  type McpGenerationRequest,
  type McpMediaReference,
  type McpObservation,
  type McpOutput,
  type McpPlan,
  type McpPollContext,
  type McpProfileApi,
  type McpServiceProfile,
  type McpSubmission,
  type McpUploadedMedia
} from "../mcp-service-profile.js";
import { safeFetch } from "../safe-url.js";
import type { ImageModel, VideoModel } from "../types.js";

export const KLING_MCP_URL = "https://kling.ai/mcp";
/** Maximum reference image size accepted before requesting an upload ticket. */
export const KLING_MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** Maximum reference video size accepted before requesting an upload ticket. */
export const KLING_MAX_VIDEO_BYTES = 200 * 1024 * 1024;
const KLING_SUBMIT_TIMEOUT_MS = 120_000;

const KLING_TASKS = {
  text_to_image: "text_to_image",
  image_to_image: "image_to_image",
  text_to_video: "text_to_video",
  image_to_video: "image_to_video",
  omni_ref_video: "reference_to_video",
  motion_control: "reference_to_video"
} as const;

type KlingTool = keyof typeof KLING_TASKS;

const specSchema = z.object({
  model: z.string().min(1),
  arguments: z
    .array(
      z.object({
        name: z.string(),
        required: z.boolean().optional(),
        default: z.string().optional(),
        allowedValues: z.array(z.string()).optional()
      })
    )
    .default([]),
  inputs: z
    .array(z.object({ name: z.string(), required: z.boolean().optional() }))
    .default([])
});

type KlingModelSpec = z.infer<typeof specSchema>;

const identitySchema = z.object({
  availableModels: z.record(z.string(), z.object({ models: z.array(specSchema) }))
});

const jsonObjectSchema = z.record(z.string(), z.unknown());

export interface KlingCatalogMeta {
  readonly availableModels: Record<string, { models: KlingModelSpec[] }>;
}

export interface KlingSubmitPayload {
  readonly model: string;
  readonly arguments: Array<{ name: string; value: string }>;
}

// Kling spells GPT Image 2 differently for editing. Keep the wire ID on the spec.
function toKlingModelId(tool: KlingTool, id: string): string {
  if (tool === "motion_control") return "motion-" + id;
  return id === "gpt-image2" ? "gpt-image-2" : id;
}

function isMp4Bytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  );
}

function validateKlingReferenceBytes(ref: McpMediaReference): {
  contentType: string;
  filename: string;
} {
  const isVideo = ref.kind === "video";
  const maxBytes = isVideo ? KLING_MAX_VIDEO_BYTES : KLING_MAX_IMAGE_BYTES;
  if (ref.bytes.byteLength === 0) {
    throw new Error("Kling MCP reference file is empty");
  }
  if (ref.bytes.byteLength > maxBytes) {
    throw new Error(
      `Kling MCP ${isVideo ? "video" : "image"} reference exceeds the ${maxBytes} byte limit`
    );
  }
  const contentType = isVideo ? "video/mp4" : sniffImageMime(ref.bytes);
  if (
    !contentType ||
    (!isVideo && !["image/png", "image/jpeg"].includes(contentType))
  ) {
    throw new Error("Kling MCP needs a PNG or JPEG reference");
  }
  if (isVideo && !isMp4Bytes(ref.bytes)) {
    throw new Error("Kling MCP needs an MP4 reference");
  }
  return {
    contentType,
    filename: "reference." + contentType.split("/")[1]
  };
}

function buildKlingArguments(
  model: KlingModelSpec,
  request: McpGenerationRequest
): Array<{ name: string; value: string }> {
  const values: Record<string, string | number | null | undefined> = {
    prompt: [
      request.prompt,
      request.negativePrompt && "Avoid: " + request.negativePrompt
    ]
      .filter(Boolean)
      .join("\n"),
    aspect_ratio: request.aspectRatio,
    resolution: request.resolution,
    img_resolution: request.resolution,
    imageCount: 1,
    image_count: 1,
    duration: request.durationSeconds,
    motionDirection: "motion_direction"
  };

  return model.arguments.flatMap(
    ({ name, required, default: fallback, allowedValues }) => {
      let value = values[name];
      if (
        value == null ||
        value === "auto" ||
        (value === "" && name !== "prompt")
      ) {
        if (!required) return [];
        value =
          fallback ??
          (name === "img_resolution" ? allowedValues?.[0] : undefined);
      }
      if (value == null) throw new Error("Kling requires " + name);
      if (allowedValues?.length) {
        const match = allowedValues.find(
          (v) => v.toLowerCase() === String(value).toLowerCase()
        );
        if (!match) {
          throw new Error(
            "Unsupported Kling " + name + ". Choose " + allowedValues.join(", ")
          );
        }
        value = match;
      }
      return [{ name, value: String(value) }];
    }
  );
}

const KLING_FAILED_STATUSES = new Set([
  "failed",
  "failure",
  "error",
  "rejected",
  "denied"
]);
const KLING_CANCELLED_STATUSES = new Set(["canceled", "cancelled"]);
const KLING_PENDING_STATUSES = new Set([
  "submitted",
  "running",
  "processing",
  "queued",
  "pending"
]);
const KLING_ENVELOPE_KEYS = [
  "data",
  "job",
  "jobs",
  "task",
  "tasks",
  "task_result",
  "result",
  "results",
  "output",
  "outputs",
  "item",
  "items",
  "resource",
  "resources",
  "work",
  "works"
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

type KlingClassifiedStatus =
  | { readonly kind: "failed"; readonly raw: string }
  | { readonly kind: "cancelled"; readonly raw: string }
  | { readonly kind: "pending"; readonly raw: string }
  | null;

/**
 * Inspect all status keys (`status`, `state`, `taskStatus`, `task_status`)
 * independently so a non-terminal outer `status: "ok"` cannot mask a terminal
 * `state: "rejected"` or `state: "failed"` (F64, F93).
 */
function classifyKlingStatusFields(
  record: Record<string, unknown>
): KlingClassifiedStatus {
  const values: string[] = [];
  for (const key of ["status", "state", "taskStatus", "task_status"]) {
    const val = record[key];
    if (typeof val === "string" && val.trim()) {
      values.push(val.trim().toLowerCase());
    }
  }
  for (const v of values) {
    if (KLING_FAILED_STATUSES.has(v)) return { kind: "failed", raw: v };
  }
  for (const v of values) {
    if (KLING_CANCELLED_STATUSES.has(v)) return { kind: "cancelled", raw: v };
  }
  for (const v of values) {
    if (KLING_PENDING_STATUSES.has(v)) return { kind: "pending", raw: v };
  }
  return null;
}

function extractKlingGenerationId(payload: Record<string, unknown>): string | undefined {
  const top = payload.generation_id ?? payload.generationId;
  if (typeof top === "string" && top.length > 0) return top;
  if (isRecord(payload.data)) {
    const nested = payload.data.generation_id ?? payload.data.generationId;
    if (typeof nested === "string" && nested.length > 0) return nested;
  }
  return undefined;
}

function readKlingRejectionMessage(
  value: unknown,
  depth = 0
): string | null {
  if (depth > 8 || value == null) return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = readKlingRejectionMessage(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (!isRecord(value)) return null;
  for (const k of [
    "error",
    "error_message",
    "failure_reason",
    "detail",
    "reason",
    "message"
  ]) {
    const v = value[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (isRecord(v)) {
      const inner = v.message ?? v.error ?? v.detail ?? v.reason;
      if (typeof inner === "string" && inner.trim()) return inner.trim();
    }
  }
  for (const envKey of KLING_ENVELOPE_KEYS) {
    const nested = value[envKey];
    if (nested != null && typeof nested === "object") {
      const found = readKlingRejectionMessage(nested, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

interface KlingSubmissionRejectionMatch {
  readonly detail: string | null;
  readonly rawStatus?: string;
}

function findKlingSubmissionRejection(
  payload: unknown,
  depth = 0
): KlingSubmissionRejectionMatch | null {
  if (depth > 8 || payload == null) return null;
  if (Array.isArray(payload)) {
    let fallbackMatch: KlingSubmissionRejectionMatch | null = null;
    for (const item of payload) {
      const found = findKlingSubmissionRejection(item, depth + 1);
      if (found?.detail) return found;
      if (found && !fallbackMatch) fallbackMatch = found;
    }
    return fallbackMatch;
  }
  if (!isRecord(payload)) return null;
  let nestedMatch: KlingSubmissionRejectionMatch | null = null;
  for (const envKey of KLING_ENVELOPE_KEYS) {
    const nested = payload[envKey];
    if (nested != null && typeof nested === "object") {
      const found = findKlingSubmissionRejection(nested, depth + 1);
      if (found?.detail) return found;
      if (found && !nestedMatch) nestedMatch = found;
    }
  }
  if (nestedMatch) {
    return {
      detail: readKlingRejectionMessage(payload),
      rawStatus: nestedMatch.rawStatus
    };
  }
  const explicitRejectionFlag =
    payload.success === false || payload.ok === false;
  const classified = classifyKlingStatusFields(payload);
  if (
    explicitRejectionFlag ||
    (classified && (classified.kind === "failed" || classified.kind === "cancelled"))
  ) {
    return {
      detail: readKlingRejectionMessage(payload),
      rawStatus: classified?.raw
    };
  }
  const hasId = extractKlingGenerationId(payload) !== undefined;
  if (!hasId) {
    if (typeof payload.error === "string" && payload.error.trim()) {
      return { detail: payload.error.trim() };
    }
    if (isRecord(payload.error)) {
      const detail = readKlingRejectionMessage(payload.error);
      if (detail) return { detail };
    }
  }
  return null;
}

function extractKlingSubmissionRejection(payload: unknown): string | null {
  const match = findKlingSubmissionRejection(payload);
  if (!match) return null;
  const detail = match.detail ?? readKlingRejectionMessage(payload);
  if (detail) return detail;
  return match.rawStatus
    ? `Kling submission ${match.rawStatus}`
    : "Kling submission rejected";
}

interface KlingCollectedOutput {
  readonly id?: string;
  readonly url: string;
}

interface KlingTaskInspection {
  readonly state: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  readonly outputs: KlingCollectedOutput[];
  readonly error?: string;
}

interface KlingResolvedId {
  readonly id: string;
  readonly specific: boolean;
}

/**
 * Give media/variation-specific identifiers precedence over generic envelope
 * `id` so `{"id":"job","image_id":"A","image":{"url":"..."}}` extracts `"A"`
 * instead of the shared job ID `"job"` (F107).
 */
function readKlingOutputId(
  row: Record<string, unknown>,
  video: boolean
): KlingResolvedId | undefined {
  const specificKeys = video
    ? [
        "video_id",
        "videoId",
        "output_id",
        "outputId",
        "media_id",
        "mediaId",
        "asset_id",
        "assetId",
        "variation_id",
        "variationId",
        "result_id",
        "resultId",
        "resource_id",
        "resourceId",
        "work_id",
        "workId",
        "image_id",
        "imageId"
      ]
    : [
        "image_id",
        "imageId",
        "output_id",
        "outputId",
        "media_id",
        "mediaId",
        "asset_id",
        "assetId",
        "variation_id",
        "variationId",
        "result_id",
        "resultId",
        "resource_id",
        "resourceId",
        "work_id",
        "workId",
        "video_id",
        "videoId"
      ];
  for (const key of specificKeys) {
    const val = row[key];
    if ((typeof val === "string" || typeof val === "number") && String(val).trim()) {
      return { id: String(val).trim(), specific: true };
    }
  }
  const generic = row.id;
  if (
    (typeof generic === "string" || typeof generic === "number") &&
    String(generic).trim()
  ) {
    return { id: String(generic).trim(), specific: false };
  }
  return undefined;
}

function collectKlingResultOutputs(
  data: unknown,
  video: boolean,
  outputs: KlingCollectedOutput[],
  inheritedId?: KlingResolvedId,
  depth = 0
): {
  terminal?: "failed" | "cancelled";
  explicitFailure?: boolean;
  pending?: boolean;
  status?: string;
} {
  if (depth > 12 || data == null) return {};
  if (Array.isArray(data)) {
    let sawPending = false;
    let sawExplicitFailure = false;
    let cancelledOutcome: { terminal: "cancelled"; status?: string } | null = null;
    // Preserve parent media ID through unambiguous single-element arrays while
    // clearing inheritance for multi-element arrays (F107).
    const itemInheritedId = data.length === 1 ? inheritedId : undefined;
    for (const item of data) {
      const outcome = collectKlingResultOutputs(
        item,
        video,
        outputs,
        itemInheritedId,
        depth + 1
      );
      if (outcome.terminal === "failed") return outcome;
      if (outcome.terminal === "cancelled") {
        cancelledOutcome ??= { terminal: "cancelled", status: outcome.status };
      }
      if (outcome.explicitFailure) sawExplicitFailure = true;
      if (outcome.pending) sawPending = true;
    }
    if (cancelledOutcome) return cancelledOutcome;
    const outcome: { explicitFailure?: boolean; pending?: boolean } = {};
    if (sawExplicitFailure) {
      outcome.explicitFailure = true;
    }
    if (sawPending) {
      outcome.pending = true;
    }
    return outcome;
  }

  const parsed = jsonObjectSchema.safeParse(data);
  if (!parsed.success) return {};
  const row = parsed.data;
  const classified = classifyKlingStatusFields(row);

  // Evaluate explicit terminal statuses (`failed`, `cancelled`) FIRST even
  // when `success: false` / `ok: false` is also present (F110).
  if (classified?.kind === "failed") {
    return { terminal: "failed", status: classified.raw };
  }
  if (classified?.kind === "cancelled") {
    return { terminal: "cancelled", status: classified.raw };
  }

  const rowPending = classified?.kind === "pending";
  const rowId = readKlingOutputId(row, video);
  // Compute specificity-aware effective ID once at node entry so a generic
  // `id: "job"` on a URL-bearing child never overrides an inherited
  // media-specific `image_id`/`video_id` (F107).
  const effectiveId: KlingResolvedId | undefined = rowId?.specific
    ? rowId
    : inheritedId?.specific
      ? inheritedId
      : (rowId ?? inheritedId);

  if (!rowPending) {
    const url =
      row.url ??
      (video
        ? (row.videoUrl ?? row.video_url)
        : (row.imageUrl ?? row.image_url));
    if (
      typeof url === "string" &&
      url.startsWith("https://") &&
      !(video && row.type === "image")
    ) {
      const id = effectiveId?.id;
      // Deduplicate only identical `(id, url)` pairs so conflicting URLs under
      // the same id remain visible to downstream unique-match checks (F101).
      const alreadyPresent = outputs.some(
        (existing) => existing.id === id && existing.url === url
      );
      if (!alreadyPresent) {
        const entry: { id?: string; url: string } = { url };
        if (id) {
          entry.id = id;
        }
        outputs.push(entry);
      }
    }
  }

  // Always traverse child containers even when an outer status is pending so a
  // terminal child `{ state: "failed" }` inside `{ status: "running", tasks: [...] }`
  // is surfaced immediately (F93). Inherit `effectiveId` uniformly across ALL
  // single-object wrappers (F86, F107), never across arrays.
  let sawPending = rowPending;
  let sawExplicitFailure = row.success === false || row.ok === false;
  let cancelledOutcome: { terminal: "cancelled"; status?: string } | null = null;
  for (const field of [
    "tasks",
    "task",
    "jobs",
    "job",
    "data",
    "items",
    "item",
    "results",
    "result",
    "outputs",
    "output",
    "resources",
    "resource",
    "works",
    "work",
    "task_result",
    video ? "videos" : "images",
    video ? "video" : "image"
  ]) {
    const child = row[field];
    if (child == null) continue;
    const childInheritedId =
      !Array.isArray(child) || child.length === 1 ? effectiveId : undefined;
    const outcome = collectKlingResultOutputs(
      child,
      video,
      outputs,
      childInheritedId,
      depth + 1
    );
    if (outcome.terminal === "failed") return outcome;
    if (outcome.terminal === "cancelled") {
      cancelledOutcome ??= { terminal: "cancelled", status: outcome.status };
    }
    if (outcome.explicitFailure) sawExplicitFailure = true;
    if (outcome.pending) sawPending = true;
  }

  if (cancelledOutcome) return cancelledOutcome;
  const outcome: { explicitFailure?: boolean; pending?: boolean } = {};
  if (sawExplicitFailure) {
    outcome.explicitFailure = true;
  }
  if (sawPending) {
    outcome.pending = true;
  }
  return outcome;
}

function inspectKlingTask(data: unknown, video: boolean): KlingTaskInspection {
  const outputs: KlingCollectedOutput[] = [];
  const outcome = collectKlingResultOutputs(data, video, outputs);
  if (outcome.terminal === "failed") {
    return {
      state: "failed",
      outputs: [],
      error:
        readKlingRejectionMessage(data) ??
        "Kling generation " + (outcome.status ?? "failed")
    };
  }
  if (outcome.terminal === "cancelled") {
    return {
      state: "cancelled",
      outputs: [],
      error:
        readKlingRejectionMessage(data) ??
        "Kling generation " + (outcome.status ?? "cancelled")
    };
  }
  if (outcome.explicitFailure) {
    // A `success: false` / `ok: false` query reply without an authoritative
    // terminal job status (`failed`/`cancelled`) is a transient query error,
    // not a terminal job failure — throw a normal Error so polling retries
    // instead of killing a running paid job (F111).
    throw new Error(
      readKlingRejectionMessage(data) ?? "Kling status query failed temporarily"
    );
  }
  if (outputs.length > 0 && !outcome.pending) {
    return { state: "succeeded", outputs };
  }
  return { state: outcome.pending ? "running" : "queued", outputs: [] };
}

/**
 * Extract the first valid result URL from a Kling `query_tasks` payload.
 * Only inspects result containers; input media and cover URLs are ignored.
 * Throws when Kling reports a failed or cancelled status.
 */
export function klingResult(data: unknown, video: boolean): string | undefined {
  const inspected = inspectKlingTask(data, video);
  if (inspected.state === "failed" || inspected.state === "cancelled") {
    throw new Error(inspected.error ?? "Kling generation " + inspected.state);
  }
  return inspected.outputs[0]?.url;
}

const KLING_UPLOAD_TOOLS = new Set<KlingTool>([
  "image_to_image",
  "image_to_video",
  "omni_ref_video",
  "motion_control"
]);

function filterAvailableKlingModels(
  available: Record<string, { models: KlingModelSpec[] }>,
  availableTools: ReadonlySet<string>
): Record<string, { models: KlingModelSpec[] }> {
  const hasUpload = availableTools.has("file_upload");
  const filtered: Record<string, { models: KlingModelSpec[] }> = {};
  for (const tool of Object.keys(KLING_TASKS) as KlingTool[]) {
    if (!availableTools.has(tool)) continue;
    const rawModels = available[tool]?.models ?? [];
    const usable = rawModels.filter((entry) => {
      const needsUpload =
        KLING_UPLOAD_TOOLS.has(tool) ||
        entry.inputs.some((input) => input.required === true);
      return !needsUpload || hasUpload;
    });
    if (usable.length > 0) {
      filtered[tool] = { models: usable };
    }
  }
  return filtered;
}

function readKlingAccountIdentity(
  raw: Record<string, unknown>
): { accountRef: string | null; accountLabel: string | null } {
  const roots: Record<string, unknown>[] = isRecord(raw.data)
    ? [raw, raw.data]
    : [raw];
  const containers: Record<string, unknown>[] = [...roots];
  for (const root of roots) {
    for (const key of ["user", "account", "profile", "member", "workspace"]) {
      const nested = root[key];
      if (isRecord(nested)) {
        containers.push(nested);
      }
    }
  }
  let accountRef: string | null = null;
  let accountLabel: string | null = null;
  for (const obj of containers) {
    if (!accountRef) {
      for (const k of [
        "account_ref",
        "accountRef",
        "account_id",
        "accountId",
        "user_id",
        "userId",
        "uid",
        "sub",
        "id"
      ]) {
        const v = obj[k];
        if ((typeof v === "string" || typeof v === "number") && String(v).trim()) {
          accountRef = String(v).trim();
          break;
        }
      }
    }
    if (!accountLabel) {
      for (const k of [
        "account_label",
        "accountLabel",
        "email",
        "username",
        "user_name",
        "displayName",
        "display_name",
        "nickname",
        "name"
      ]) {
        const v = obj[k];
        if (typeof v === "string" && v.trim()) {
          accountLabel = v.trim();
          break;
        }
      }
    }
  }
  return { accountRef, accountLabel };
}

function parseKlingOutputKind(context?: McpPollContext): "image" | "video" {
  if (context?.outputKind === "image") return "image";
  if (context?.outputKind === "video") return "video";
  if (typeof context?.statusLocator === "string") {
    if (context.statusLocator === "image") return "image";
    if (context.statusLocator === "video") return "video";
    if (context.statusLocator.startsWith("{")) {
      try {
        const parsed = JSON.parse(context.statusLocator) as {
          outputKind?: unknown;
        };
        if (parsed.outputKind === "image") return "image";
        if (parsed.outputKind === "video") return "video";
      } catch {
        // Ignore non-JSON status locators.
      }
    }
  }
  return "video";
}

function buildCatalogModels(
  available: Record<string, { models: KlingModelSpec[] }>,
  video: boolean
): VideoModel[] {
  const rows = new Map<string, VideoModel>();
  for (const tool of Object.keys(KLING_TASKS) as KlingTool[]) {
    const task = KLING_TASKS[tool];
    if (task.endsWith("video") !== video) continue;
    for (const entry of available[tool]?.models ?? []) {
      const id = toKlingModelId(tool, entry.model);
      const values = (key: string) =>
        entry.arguments.find((a) => a.name === key)?.allowedValues;
      const row: VideoModel = rows.get(id) ?? {
        id,
        name: "Kling MCP · " + id,
        provider: PROVIDER_IDS.KLING_MCP,
        supportedTasks: [],
        resolutions: values(video ? "resolution" : "img_resolution"),
        aspectRatios: values("aspect_ratio")
      };
      if (video) {
        row.durations ??= values("duration")
          ?.map(Number)
          .filter((n) => n > 0);
      }
      if (tool === "image_to_video") {
        row.endFrame = entry.inputs.some((i) => i.name === "tail_image")
          ? "optional"
          : "none";
      }
      if (tool === "motion_control") {
        row.inputs = { image: 1, video: 1, audio: 0 };
      }
      row.supportedTasks?.push(task);
      rows.set(id, row);
    }
  }
  return [...rows.values()];
}

function resolveKlingTool(request: McpGenerationRequest): KlingTool {
  if (request.task === "reference_to_video") {
    if (request.audios?.length) {
      throw new Error("Audio references are not supported by this adapter");
    }
    const motion = request.modelId.startsWith("motion-");
    if (
      motion &&
      ((request.images?.length ?? 0) !== 1 || (request.videos?.length ?? 0) !== 1)
    ) {
      throw new Error("Motion Control requires one image and one MP4");
    }
    return motion ? "motion_control" : "omni_ref_video";
  }
  if (
    request.task === "text_to_image" ||
    request.task === "image_to_image" ||
    request.task === "text_to_video" ||
    request.task === "image_to_video"
  ) {
    return request.task;
  }
  throw new Error(`Kling MCP does not support ${request.task}`);
}

export const KLING_SERVICE_PROFILE: McpServiceProfile<
  KlingCatalogMeta,
  KlingSubmitPayload
> = {
  service: "kling",
  providerId: PROVIDER_IDS.KLING_MCP,
  displayName: "Kling AI (your account)",
  resources: [KLING_MCP_URL],
  legacyStdioServerIds: ["kling_ai"],
  contractVerified: true,
  capabilities: [
    "text_to_image",
    "image_to_image",
    "text_to_video",
    "image_to_video",
    "reference_to_video"
  ],
  tools: {
    who_am_i: {
      required: true,
      spending: false,
      requiredArgs: [],
      knownArgs: []
    },
    query_tasks: {
      required: true,
      spending: false,
      expectedArgs: ["generationId"],
      knownArgs: ["generationId"]
    },
    query_membership_and_credits: {
      required: false,
      spending: false,
      requiredArgs: [],
      knownArgs: []
    },
    file_upload: {
      required: false,
      spending: false,
      expectedArgs: ["filename", "contentType", "size"],
      knownArgs: ["filename", "contentType", "size"]
    },
    text_to_image: {
      required: false,
      spending: true,
      expectedArgs: ["model", "arguments"],
      knownArgs: ["model", "arguments"],
      timeoutMs: KLING_SUBMIT_TIMEOUT_MS
    },
    image_to_image: {
      required: false,
      spending: true,
      expectedArgs: ["model", "arguments"],
      knownArgs: ["model", "arguments", "inputs"],
      timeoutMs: KLING_SUBMIT_TIMEOUT_MS
    },
    text_to_video: {
      required: false,
      spending: true,
      expectedArgs: ["model", "arguments"],
      knownArgs: ["model", "arguments"],
      timeoutMs: KLING_SUBMIT_TIMEOUT_MS
    },
    image_to_video: {
      required: false,
      spending: true,
      expectedArgs: ["model", "arguments"],
      knownArgs: ["model", "arguments", "inputs"],
      timeoutMs: KLING_SUBMIT_TIMEOUT_MS
    },
    omni_ref_video: {
      required: false,
      spending: true,
      expectedArgs: ["model", "arguments"],
      knownArgs: ["model", "arguments", "inputs"],
      timeoutMs: KLING_SUBMIT_TIMEOUT_MS
    },
    motion_control: {
      required: false,
      spending: true,
      expectedArgs: ["model", "arguments"],
      knownArgs: ["model", "arguments", "inputs"],
      timeoutMs: KLING_SUBMIT_TIMEOUT_MS
    }
  },
  defaultPollIntervalMs: 5_000,
  defaultTimeoutSeconds: 1_800,
  supportsCancel: false,

  async account(
    api: McpProfileApi,
    signal?: AbortSignal
  ): Promise<McpAccount> {
    let accountRef = api.server.accountRef ?? null;
    let accountLabel = api.server.accountLabel ?? null;
    let balance: { amount: number; unit: string } | null = null;
    if (!accountRef || !accountLabel) {
      try {
        const who = await api.callJson("who_am_i", {}, signal);
        const extracted = readKlingAccountIdentity(who);
        accountRef ??= extracted.accountRef;
        accountLabel ??= extracted.accountLabel;
      } catch {
        // Optional identity lookup.
      }
    }
    if (api.availableTools.has("query_membership_and_credits")) {
      try {
        const credits = await api.callJson(
          "query_membership_and_credits",
          {},
          signal
        );
        const extracted = readKlingAccountIdentity(credits);
        accountRef ??= extracted.accountRef;
        accountLabel ??= extracted.accountLabel;
        const creditData = isRecord(credits.data) ? credits.data : credits;
        const rawAmount =
          credits.credits ??
          credits.remainingCredits ??
          credits.remaining_credits ??
          credits.balance ??
          creditData.credits ??
          creditData.remainingCredits ??
          creditData.remaining_credits ??
          creditData.balance;
        if (typeof rawAmount === "number" && Number.isFinite(rawAmount)) {
          balance = { amount: rawAmount, unit: "credits" };
        }
      } catch {
        // Optional account credit lookup; ignore if unavailable.
      }
    }
    return {
      accountRef,
      accountLabel,
      balance
    };
  },

  async catalog(
    api: McpProfileApi,
    signal?: AbortSignal
  ): Promise<McpCatalog<KlingCatalogMeta>> {
    const raw = await api.callJson("who_am_i", {}, signal);
    const catalogPayload =
      raw.availableModels !== undefined
        ? raw
        : isRecord(raw.data)
          ? raw.data
          : raw;
    const parsed = identitySchema.parse(catalogPayload);
    const available = filterAvailableKlingModels(
      parsed.availableModels,
      api.availableTools
    );
    const imageModels: ImageModel[] = buildCatalogModels(available, false);
    const videoModels: VideoModel[] = buildCatalogModels(available, true);
    return {
      imageModels,
      videoModels,
      meta: { availableModels: available }
    };
  },

  plan(
    request: McpGenerationRequest,
    catalog: McpCatalog<KlingCatalogMeta>
  ): McpPlan<KlingSubmitPayload> {
    const tool = resolveKlingTool(request);
    const available = catalog.meta?.availableModels ?? {};
    const entry = available[tool]?.models.find(
      (m) => toKlingModelId(tool, m.model) === request.modelId
    );
    if (!entry) {
      throw new Error("Kling MCP does not offer this model for " + tool);
    }
    if (!request.prompt?.trim() && tool !== "image_to_video") {
      throw new Error("Kling requires a prompt");
    }

    const args = buildKlingArguments(entry, request);
    const slots = entry.inputs;
    const images = request.images ?? [];
    const videos = request.videos ?? [];
    const imageSlots = slots.filter((x) =>
      /^(image$|image_|first_image|tail_image|subject_image_)/.test(x.name)
    );
    const videoSlots = slots.filter((x) => x.name.startsWith("video"));

    const mappedRefs: Array<{
      ref: McpMediaReference;
      slot: (typeof slots)[number] | undefined;
    }> = [
      ...images.map((bytes, i) => ({
        ref: { kind: "image" as const, bytes, slot: imageSlots[i]?.name },
        slot: imageSlots[i]
      })),
      ...videos.map((bytes, i) => ({
        ref: { kind: "video" as const, bytes, slot: videoSlots[i]?.name },
        slot: videoSlots[i]
      }))
    ];

    if (
      mappedRefs.some((r) => !r.slot) ||
      slots.some((s) => s.required && !mappedRefs.some((r) => r.slot === s))
    ) {
      throw new Error("Unsupported Kling reference count");
    }

    // Validate media bytes purely before any upload call is made.
    for (const item of mappedRefs) {
      validateKlingReferenceBytes(item.ref);
    }

    return {
      tool,
      modelId: request.modelId,
      task: request.task,
      outputKind: KLING_TASKS[tool].endsWith("video") ? "video" : "image",
      payload: {
        model: entry.model,
        arguments: args
      },
      uploads: mappedRefs.map((item) => item.ref)
    };
  },

  async upload(
    api: McpProfileApi,
    ref: McpMediaReference,
    signal?: AbortSignal
  ): Promise<McpUploadedMedia> {
    const { contentType, filename } = validateKlingReferenceBytes(ref);
    const ticket = await api.callJson(
      "file_upload",
      { filename, contentType, size: ref.bytes.length },
      signal
    );
    const ticketPayload =
      typeof ticket.ticket === "string"
        ? ticket
        : isRecord(ticket.data)
          ? ticket.data
          : ticket;
    const body = new FormData();
    body.set("ticket", z.string().min(1).parse(ticketPayload.ticket));
    body.set(
      "file",
      new Blob([Uint8Array.from(ref.bytes)], { type: contentType }),
      filename
    );
    const endpoint = z
      .string()
      .parse(ticketPayload.upload_url ?? ticketPayload.uploadUrl);
    const result = await safeFetch(endpoint, { method: "POST", body, signal }, 0);
    if (!result.ok) {
      throw new Error("Kling upload failed with HTTP " + result.status);
    }
    const raw = jsonObjectSchema.parse(await result.json());
    const file = jsonObjectSchema.parse(raw.data ?? raw);
    const url = z
      .string()
      .regex(/^https:\/\//)
      .parse(file.url ?? file.file_url ?? file.fileUrl);
    return {
      kind: ref.kind,
      slot: ref.slot,
      url,
      mimeType: contentType
    };
  },

  async submit(
    api: McpProfileApi,
    plan: McpPlan<KlingSubmitPayload>,
    uploads: readonly McpUploadedMedia[],
    signal?: AbortSignal
  ): Promise<McpSubmission> {
    const payload: Record<string, unknown> = {
      model: plan.payload.model,
      arguments: plan.payload.arguments
    };
    if (uploads.length > 0) {
      payload.inputs = uploads.map((u) => ({
        name: u.slot,
        inputType: "URL",
        url: u.url
      }));
    }
    const job = await api.callJson(
      plan.tool,
      payload,
      signal,
      plan.timeoutMs ?? KLING_SUBMIT_TIMEOUT_MS
    );
    const rejection = extractKlingSubmissionRejection(job);
    if (rejection) {
      throw new McpProfileRejectionError("kling", plan.tool, rejection);
    }
    const generationId = z.string().min(1).parse(extractKlingGenerationId(job));
    return {
      kind: "job",
      remoteId: generationId,
      statusLocator: plan.outputKind
    };
  },

  async poll(
    api: McpProfileApi,
    remoteId: string,
    context?: McpPollContext,
    signal?: AbortSignal
  ): Promise<McpObservation> {
    const state = await api.callJson(
      "query_tasks",
      { generationId: remoteId },
      signal
    );
    const isVideo = parseKlingOutputKind(context) === "video";
    const inspected = inspectKlingTask(state, isVideo);
    const outputs: McpOutput[] | undefined =
      inspected.outputs.length > 0
        ? inspected.outputs.map((item) => {
            const output: {
              id?: string;
              kind: "video" | "image";
              url: string;
            } = {
              kind: isVideo ? "video" : "image",
              url: item.url
            };
            if (item.id) {
              output.id = item.id;
            }
            return output;
          })
        : undefined;
    return {
      state: inspected.state,
      outputs,
      error: inspected.error,
      raw: state
    };
  }
};
