/**
 * Suno Visuals REST helpers (`text_to_image`, `image_to_image`,
 * `text_to_video`, `image_to_video`, `extend_video`).
 *
 * Every network call executes inside the user's logged-in `suno.com` Chrome
 * tab through `/a/api/visual/*` using the same Clerk JWT (`__session`),
 * `Device-Id`, and `Browser-Token` headers as Suno's audio endpoints. Media
 * uploads use presigned S3 POST forms from `/a/api/visual/assets/uploads`, and
 * finished images/videos download through `ExtensionTab.download` after
 * `/a/api/visual/assets/{id}/download` reports `status: "ready"`.
 */
import { createLogger } from "@nodetool-ai/config";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { sniffImageMime } from "./image-mime.js";
import { isFatalTabError, sleepWithSignal } from "./extension-tab.js";
import type { SunoTabContext } from "./suno-provider.js";
import {
  SUNO_DEFAULT_IMAGE_MODEL,
  SUNO_DEFAULT_VIDEO_MODEL,
  SUNO_IMAGE_MODEL_SPECS,
  SUNO_VIDEO_MODEL_SPECS,
  type SunoImageModelSpec,
  type SunoVideoModelSpec
} from "./suno-models.js";
import type {
  ExtendVideoParams,
  ImageModel,
  ImageToImageParams,
  ImageToVideoParams,
  TextToImageParams,
  TextToVideoParams,
  VideoModel
} from "./types.js";

const log = createLogger("nodetool.runtime.providers.suno.visuals");

const VISUAL_POLL_INTERVAL_MS = 2_000;
const VISUAL_UPLOAD_TIMEOUT_MS = 120_000;
const VISUAL_UPLOAD_POLL_MS = 1_500;
const VISUAL_IMAGE_TIMEOUT_MS = 3 * 60_000;
const VISUAL_VIDEO_TIMEOUT_MS = 8 * 60_000;
const VISUAL_DOWNLOAD_PREP_TIMEOUT_MS = 3 * 60_000;
const VISUAL_DOWNLOAD_TIMEOUT_MS = 180_000;
const MAX_VISUAL_POLL_FAILURES = 5;

export interface SunoVisualCatalog {
  imageModels: ImageModel[];
  videoModels: VideoModel[];
  imageSpecs: SunoImageModelSpec[];
  videoSpecs: SunoVideoModelSpec[];
}

export interface SunoVisualTabOps {
  readonly authPreamble: string;
  readonly evaluate: <T>(
    ctx: SunoTabContext,
    expression: string,
    timeoutMs?: number
  ) => Promise<T>;
}

interface VisualTake {
  status?: string;
  assetId?: string;
  asset?: { id?: string; url?: string; contentType?: string } | null;
  error?: { code?: string; message?: string } | null;
  errorMessage?: string | null;
}

interface VisualGenerationRecord {
  id: string;
  status?: string;
  takes?: VisualTake[];
  error?: { code?: string; message?: string } | null;
}

export type SunoVisualInputRole =
  | "reference"
  | "first_frame"
  | "last_frame"
  | "source";

export interface SunoVisualInput {
  ref: string;
  role: SunoVisualInputRole;
}

export interface SunoVisualGenerationBody {
  task: "text_to_image" | "image_edit" | "text_to_video" | "image_to_video" | "extend";
  model: string;
  prompt: string;
  takes: number;
  aspect: string;
  inputs?: SunoVisualInput[];
  durationSec?: number;
  resolution?: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

function sniffVideoMime(bytes: Uint8Array): string {
  if (bytes.byteLength >= 4) {
    if (
      bytes[0] === 0x1a &&
      bytes[1] === 0x45 &&
      bytes[2] === 0xdf &&
      bytes[3] === 0xa3
    ) {
      return "video/webm";
    }
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (brand === "qt  ") {
      return "video/quicktime";
    }
  }
  return "video/mp4";
}

function extForMime(mime: string): string {
  switch (mime) {
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    case "image/jpeg":
      return "jpg";
    case "video/webm":
      return "webm";
    case "video/quicktime":
      return "mov";
    default:
      return mime.startsWith("video/") ? "mp4" : "png";
  }
}

/** Pick a supported aspect ratio string for a Suno visual model. */
export function resolveSunoVisualAspect(
  requested: string | null | undefined,
  allowed: readonly string[],
  fallback: string,
  width?: number | null,
  height?: number | null
): string {
  const trimmed = requested?.trim();
  if (trimmed && allowed.includes(trimmed)) {
    return trimmed;
  }
  if (width && height && width > 0 && height > 0) {
    const target = width / height;
    let best = allowed[0] ?? fallback;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (const candidate of allowed) {
      const [wStr, hStr] = candidate.split(":");
      const w = Number(wStr);
      const h = Number(hStr);
      if (w > 0 && h > 0) {
        const diff = Math.abs(w / h - target);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = candidate;
        }
      }
    }
    return best;
  }
  return allowed.includes(fallback) ? fallback : (allowed[0] ?? fallback);
}

/** Clamp a video duration to the closest value supported by the Suno video model. */
export function resolveSunoVideoDuration(
  requested: number | null | undefined,
  spec: SunoVideoModelSpec
): number {
  if (requested == null || !Number.isFinite(requested) || requested <= 0) {
    return spec.defaultDurationSec;
  }
  let best = spec.durations[0] ?? spec.defaultDurationSec;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const d of spec.durations) {
    const diff = Math.abs(d - requested);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = d;
    }
  }
  return best;
}

export function resolveSunoImageSpec(
  modelId: string | null | undefined,
  liveSpecs?: readonly SunoImageModelSpec[]
): SunoImageModelSpec {
  const catalog = liveSpecs && liveSpecs.length > 0 ? liveSpecs : SUNO_IMAGE_MODEL_SPECS;
  const trimmed = (modelId ?? "").trim();
  if (!trimmed || trimmed.toLowerCase() === "auto") {
    return catalog.find((m) => m.id === SUNO_DEFAULT_IMAGE_MODEL) ?? catalog[0];
  }
  const lower = trimmed.toLowerCase();
  const found =
    catalog.find((m) => m.id.toLowerCase() === lower) ??
    SUNO_IMAGE_MODEL_SPECS.find((m) => m.id.toLowerCase() === lower);
  if (found) {
    return found;
  }
  throw new Error(
    `Unknown Suno image model: ${trimmed}. Available: ${catalog.map((m) => m.id).join(", ")}`
  );
}

export function resolveSunoVideoSpec(
  modelId: string | null | undefined,
  liveSpecs?: readonly SunoVideoModelSpec[]
): SunoVideoModelSpec {
  const catalog = liveSpecs && liveSpecs.length > 0 ? liveSpecs : SUNO_VIDEO_MODEL_SPECS;
  const trimmed = (modelId ?? "").trim();
  if (!trimmed || trimmed.toLowerCase() === "auto") {
    return catalog.find((m) => m.id === SUNO_DEFAULT_VIDEO_MODEL) ?? catalog[0];
  }
  const lower = trimmed.toLowerCase();
  const found =
    catalog.find((m) => m.id.toLowerCase() === lower) ??
    SUNO_VIDEO_MODEL_SPECS.find((m) => m.id.toLowerCase() === lower);
  if (found) {
    return found;
  }
  throw new Error(
    `Unknown Suno video model: ${trimmed}. Available: ${catalog.map((m) => m.id).join(", ")}`
  );
}

/** Fetch live visual models from `/a/api/visual/models`. */
export async function fetchSunoVisualCatalog(
  ctx: SunoTabContext,
  ops: SunoVisualTabOps
): Promise<SunoVisualCatalog | null> {
  const raw = await ops.evaluate<{
    status: number;
    models?: Array<{
      id?: string;
      label?: string;
      mediaType?: string;
      aspects?: string[];
      durations?: number[];
      defaultDurationSec?: number;
      resolutions?: string[];
      defaultResolution?: string;
      maxReferenceImages?: number;
      maxPromptChars?: number;
      tasks?: string[];
    }>;
  }>(
    ctx,
    `/*nt:suno-visual-models*/ (async () => {
      ${ops.authPreamble}
      const res = await fetch("/a/api/visual/models", { headers: __headers });
      if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      if (!res.ok) return { status: res.status };
      const data = await res.json();
      return { status: res.status, models: Array.isArray(data.models) ? data.models : [] };
    })()`
  );
  if (raw.status !== 200 || !Array.isArray(raw.models) || raw.models.length === 0) {
    return null;
  }

  const imageSpecs: SunoImageModelSpec[] = [];
  const videoSpecs: SunoVideoModelSpec[] = [];
  const imageModels: ImageModel[] = [];
  const videoModels: VideoModel[] = [];

  for (const m of raw.models) {
    if (typeof m.id !== "string" || !m.id) {
      continue;
    }
    const aspects =
      Array.isArray(m.aspects) && m.aspects.length > 0
        ? m.aspects.filter((a): a is string => typeof a === "string")
        : ["1:1", "9:16", "16:9"];
    const tasks = Array.isArray(m.tasks) ? m.tasks : [];

    if (m.mediaType === "image") {
      const known = SUNO_IMAGE_MODEL_SPECS.find((s) => s.id === m.id);
      const name = known?.name ?? `Suno Image ${m.label ?? m.id}`;
      const supportedTasks: string[] = [];
      if (tasks.includes("text_to_image") || tasks.length === 0) {
        supportedTasks.push("text_to_image");
      }
      if (tasks.includes("image_edit")) {
        supportedTasks.push("image_to_image");
      }
      imageSpecs.push({
        id: m.id,
        name,
        aspectRatios: aspects,
        maxReferenceImages: m.maxReferenceImages ?? known?.maxReferenceImages ?? 4,
        maxPromptChars: m.maxPromptChars ?? known?.maxPromptChars ?? 800
      });
      imageModels.push({
        id: m.id,
        name,
        provider: PROVIDER_IDS.SUNO,
        supportedTasks,
        aspectRatios: [...aspects]
      });
    } else if (m.mediaType === "video") {
      const known = SUNO_VIDEO_MODEL_SPECS.find((s) => s.id === m.id);
      const resolutions =
        Array.isArray(m.resolutions) && m.resolutions.length > 0
          ? m.resolutions.filter((r): r is string => typeof r === "string")
          : [...(known?.resolutions ?? ["720p"])];
      const defaultResolution = m.defaultResolution ?? resolutions[0] ?? "720p";
      const durations =
        Array.isArray(m.durations) && m.durations.length > 0
          ? m.durations.filter((d): d is number => typeof d === "number")
          : [...(known?.durations ?? [5, 10])];
      const name =
        known?.name ??
        `Suno Video ${m.label ?? m.id}${defaultResolution ? ` (${defaultResolution})` : ""}`;
      const supportedTasks: string[] = [];
      if (tasks.includes("text_to_video") || tasks.length === 0) {
        supportedTasks.push("text_to_video");
      }
      if (tasks.includes("image_to_video")) {
        supportedTasks.push("image_to_video");
      }
      if (tasks.includes("extend")) {
        supportedTasks.push("extend_video");
      }
      videoSpecs.push({
        id: m.id,
        name,
        aspectRatios: aspects,
        durations,
        defaultDurationSec: m.defaultDurationSec ?? durations[0] ?? 5,
        resolutions,
        defaultResolution,
        maxReferenceImages: m.maxReferenceImages ?? known?.maxReferenceImages ?? 9,
        maxPromptChars: m.maxPromptChars ?? known?.maxPromptChars ?? 30_000
      });
      videoModels.push({
        id: m.id,
        name,
        provider: PROVIDER_IDS.SUNO,
        supportedTasks,
        durations: [...durations],
        resolutions: [...resolutions],
        aspectRatios: [...aspects]
      });
    }
  }

  return { imageModels, videoModels, imageSpecs, videoSpecs };
}

/**
 * Upload an image or video asset to Suno Visuals via
 * `/a/api/visual/assets/uploads`, S3 multipart POST, `/complete`, and status
 * polling on `/a/api/visual/assets/{id}`. Returns the ready `asset.id`.
 */
export async function uploadSunoVisualAsset(
  ctx: SunoTabContext,
  ops: SunoVisualTabOps,
  bytes: Uint8Array,
  contentType: string
): Promise<string> {
  if (bytes.byteLength === 0) {
    throw new Error("Suno visual upload requires non-empty media bytes");
  }
  const b64 = bytesToBase64(bytes);
  const filename = `input.${extForMime(contentType)}`;
  const uploaded = await ops.evaluate<{
    httpStatus: number;
    assetId?: string;
    status?: string;
    error?: string;
  }>(
    ctx,
    `/*nt:suno-visual-upload*/ (async () => {
      ${ops.authPreamble}
      const bin = atob(${JSON.stringify(b64)});
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
      const blob = new Blob([arr], { type: ${JSON.stringify(contentType)} });

      const initRes = await fetch("/a/api/visual/assets/uploads", {
        method: "POST",
        headers: { ...__headers, "content-type": "application/json" },
        body: JSON.stringify({ contentType: ${JSON.stringify(contentType)}, bytes: arr.byteLength })
      });
      if (initRes.status === 401 || initRes.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      const initData = await initRes.json().catch(() => ({}));
      if (!initRes.ok || !initData?.asset?.id || !initData?.upload?.url) {
        return {
          httpStatus: initRes.status,
          error: initData?.error?.message || initData?.detail || ("Upload initiate HTTP " + initRes.status)
        };
      }
      const assetId = initData.asset.id;
      const form = new FormData();
      const fields = initData.upload.fields || {};
      for (const [k, v] of Object.entries(fields)) {
        if (typeof v === "string") form.append(k, v);
      }
      form.append("file", blob, ${JSON.stringify(filename)});
      const s3Res = await fetch(initData.upload.url, { method: "POST", body: form });
      if (!s3Res.ok) {
        return { httpStatus: s3Res.status, error: "S3 upload HTTP " + s3Res.status };
      }
      const finRes = await fetch("/a/api/visual/assets/uploads/" + encodeURIComponent(assetId) + "/complete", {
        method: "POST",
        headers: __headers
      });
      if (finRes.status === 401 || finRes.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      const finData = await finRes.json().catch(() => ({}));
      if (!finRes.ok) {
        return {
          httpStatus: finRes.status,
          error: finData?.error?.message || finData?.detail || ("Upload complete HTTP " + finRes.status)
        };
      }
      return {
        httpStatus: finRes.status,
        assetId,
        status: finData?.status || finData?.asset?.status || "pending"
      };
    })()`,
    VISUAL_UPLOAD_TIMEOUT_MS
  );

  if (!uploaded.assetId || uploaded.error) {
    throw new Error(
      `Suno visual asset upload failed: ${uploaded.error ?? `HTTP ${uploaded.httpStatus}`}`
    );
  }

  let status = uploaded.status ?? "pending";
  const deadline = Date.now() + VISUAL_UPLOAD_TIMEOUT_MS;
  while (status === "pending") {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for Suno visual upload ${uploaded.assetId}`);
    }
    await sleepWithSignal(VISUAL_UPLOAD_POLL_MS, ctx.signal);
    const check = await ops.evaluate<{
      status?: string;
      errorCode?: string;
      moderationReason?: string;
    }>(
      ctx,
      `/*nt:suno-visual-upload-poll*/ (async () => {
        ${ops.authPreamble}
        const res = await fetch("/a/api/visual/assets/" + encodeURIComponent(${JSON.stringify(uploaded.assetId)}), {
          headers: __headers
        });
        if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
        if (!res.ok) return { status: "pending" };
        const data = await res.json();
        const asset = data?.asset ?? data;
        return {
          status: asset?.status ?? "pending",
          errorCode: asset?.errorCode,
          moderationReason: asset?.moderationReason
        };
      })()`
    );
    status = check.status ?? "pending";
    if (status === "failed") {
      const detail = check.moderationReason || check.errorCode || "unknown error";
      throw new Error(`Suno rejected uploaded visual asset (${uploaded.assetId}): ${detail}`);
    }
  }

  return uploaded.assetId;
}

/** Submit `POST /a/api/visual/generations` and return its generation id. */
export async function submitSunoVisualGeneration(
  ctx: SunoTabContext,
  ops: SunoVisualTabOps,
  body: SunoVisualGenerationBody
): Promise<string> {
  const created = await ops.evaluate<{
    httpStatus: number;
    id?: string;
    code?: string;
    message?: string;
    detail?: string;
  }>(
    ctx,
    `/*nt:suno-visual-create*/ (async () => {
      ${ops.authPreamble}
      const payload = {
        ...${JSON.stringify(body)},
        idempotencyKey: crypto.randomUUID()
      };
      const res = await fetch("/a/api/visual/generations", {
        method: "POST",
        headers: { ...__headers, "content-type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      const data = await res.json().catch(() => ({}));
      return {
        httpStatus: res.status,
        id: data?.id,
        code: data?.error?.code || data?.error_type,
        message: data?.error?.message || data?.message,
        detail: data?.detail
      };
    })()`
  );

  if (created.httpStatus < 200 || created.httpStatus >= 300 || !created.id) {
    if (created.httpStatus === 402) {
      throw new Error(
        `Suno visual credits exhausted or plan required: ${created.message || created.code || "HTTP 402"}`
      );
    }
    const detail =
      created.message || created.detail || created.code || `HTTP ${created.httpStatus}`;
    throw new Error(`Suno visual generation failed (${body.task}/${body.model}): ${detail}`);
  }

  log.info("Suno visual generation submitted", {
    generationId: created.id,
    task: body.task,
    model: body.model
  });
  return created.id;
}

/** Poll `GET /a/api/visual/generations/{id}` and download the finished image/video asset. */
export async function awaitAndDownloadSunoVisual(
  ctx: SunoTabContext,
  ops: SunoVisualTabOps,
  generationId: string,
  timeoutMs: number
): Promise<Uint8Array> {
  const started = Date.now();
  let failures = 0;
  let assetId: string | null = null;
  let directUrl: string | null = null;

  for (;;) {
    let record: VisualGenerationRecord | null = null;
    try {
      record = await ops.evaluate<VisualGenerationRecord | null>(
        ctx,
        `/*nt:suno-visual-poll*/ (async () => {
          ${ops.authPreamble}
          const res = await fetch("/a/api/visual/generations/" + encodeURIComponent(${JSON.stringify(generationId)}), {
            headers: __headers
          });
          if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
          if (res.status === 429) return null;
          if (!res.ok) throw new Error("Suno visual poll failed: HTTP " + res.status);
          return await res.json();
        })()`
      );
      failures = 0;
    } catch (error) {
      if (isFatalTabError(error)) {
        ctx.slot.invalidate();
        throw error;
      }
      if (ctx.signal?.aborted) {
        throw error;
      }
      if (error instanceof Error && error.message.startsWith("Suno is not signed in")) {
        throw error;
      }
      failures += 1;
      if (failures > MAX_VISUAL_POLL_FAILURES) {
        throw error;
      }
    }

    if (record) {
      const takes = Array.isArray(record.takes) ? record.takes : [];
      const succeeded = takes.find((t) => t.status === "succeeded");
      if (succeeded) {
        assetId = succeeded.assetId ?? succeeded.asset?.id ?? null;
        directUrl = succeeded.asset?.url ?? null;
        if (assetId || directUrl) {
          break;
        }
      }
      const allSettled =
        takes.length > 0 && takes.every((t) => t.status !== "pending");
      if (record.status === "failed" || record.status === "canceled" || allSettled) {
        const takeErr = takes.find((t) => t.error?.message || t.errorMessage);
        const detail =
          takeErr?.error?.message ||
          takeErr?.errorMessage ||
          record.error?.message ||
          record.status ||
          "generation failed";
        throw new Error(`Suno visual generation ${generationId} failed: ${detail}`);
      }
    }

    if (Date.now() - started > timeoutMs) {
      ctx.slot.invalidate();
      throw new Error(
        `Suno visual generation ${generationId} did not finish within ${Math.round(timeoutMs / 1000)}s`
      );
    }
    await sleepWithSignal(VISUAL_POLL_INTERVAL_MS, ctx.signal);
  }

  let downloadUrl = directUrl;
  if (assetId) {
    const prepDeadline = Date.now() + VISUAL_DOWNLOAD_PREP_TIMEOUT_MS;
    for (;;) {
      const prep = await ops.evaluate<{
        httpStatus: number;
        status?: string;
        downloadUrl?: string;
        errorType?: string;
        detail?: string;
      }>(
        ctx,
        `/*nt:suno-visual-dl-prep*/ (async () => {
          ${ops.authPreamble}
          const res = await fetch("/a/api/visual/assets/" + encodeURIComponent(${JSON.stringify(assetId)}) + "/download", {
            headers: __headers
          });
          if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
          const data = await res.json().catch(() => ({}));
          return {
            httpStatus: res.status,
            status: data?.status,
            downloadUrl: data?.downloadUrl,
            errorType: data?.error_type,
            detail: data?.detail || data?.error?.message
          };
        })()`
      );
      if (prep.status === "ready" && prep.downloadUrl) {
        downloadUrl = prep.downloadUrl;
        break;
      }
      if (prep.errorType === "rate_limited" || prep.httpStatus === 429) {
        if (Date.now() >= prepDeadline) {
          break;
        }
        await sleepWithSignal(VISUAL_POLL_INTERVAL_MS, ctx.signal);
        continue;
      }
      if (prep.status === "error" || prep.httpStatus >= 400) {
        if (directUrl) {
          downloadUrl = directUrl;
          break;
        }
        throw new Error(
          `Suno visual download failed for ${assetId}: ${prep.detail ?? `HTTP ${prep.httpStatus}`}`
        );
      }
      if (Date.now() >= prepDeadline) {
        if (directUrl) {
          downloadUrl = directUrl;
          break;
        }
        throw new Error(`Timed out waiting for Suno visual download ${assetId}`);
      }
      await sleepWithSignal(VISUAL_POLL_INTERVAL_MS, ctx.signal);
    }
  }

  if (!downloadUrl) {
    throw new Error(`Suno visual generation ${generationId} returned no downloadable asset`);
  }
  const bytes = await ctx.slot.tab.download(
    downloadUrl,
    VISUAL_DOWNLOAD_TIMEOUT_MS,
    ctx.signal
  );
  if (bytes.byteLength === 0) {
    throw new Error(`Suno returned empty visual bytes for ${generationId}`);
  }
  return bytes;
}

export function buildTextToImageBody(
  params: TextToImageParams,
  spec: SunoImageModelSpec
): SunoVisualGenerationBody {
  const prompt = params.prompt?.trim() ?? "";
  if (!prompt) {
    throw new Error("Suno textToImage requires a non-empty prompt");
  }
  if (prompt.length > spec.maxPromptChars) {
    throw new Error(
      `Suno image prompt exceeds ${spec.maxPromptChars} characters for ${spec.id} (got ${prompt.length})`
    );
  }
  const aspect = resolveSunoVisualAspect(
    params.aspectRatio,
    spec.aspectRatios,
    "1:1",
    params.width,
    params.height
  );
  return {
    task: "text_to_image",
    model: spec.id,
    prompt,
    takes: 1,
    aspect
  };
}

export async function buildImageToImageBody(
  ctx: SunoTabContext,
  ops: SunoVisualTabOps,
  images: Uint8Array[],
  params: ImageToImageParams,
  spec: SunoImageModelSpec
): Promise<SunoVisualGenerationBody> {
  const prompt = params.prompt?.trim() ?? "";
  if (!prompt) {
    throw new Error("Suno imageToImage requires a non-empty prompt");
  }
  if (prompt.length > spec.maxPromptChars) {
    throw new Error(
      `Suno image prompt exceeds ${spec.maxPromptChars} characters for ${spec.id} (got ${prompt.length})`
    );
  }
  const sourceImages = images.filter((b) => b && b.byteLength > 0);
  if (sourceImages.length === 0) {
    throw new Error("Suno imageToImage requires at least one non-empty image");
  }
  const limited = sourceImages.slice(0, spec.maxReferenceImages);
  const inputs: SunoVisualInput[] = [];
  for (const img of limited) {
    const mime = sniffImageMime(img) ?? "image/png";
    const assetId = await uploadSunoVisualAsset(ctx, ops, img, mime);
    inputs.push({ ref: assetId, role: "reference" });
  }
  const aspect = resolveSunoVisualAspect(
    params.aspectRatio,
    spec.aspectRatios,
    "1:1",
    params.targetWidth,
    params.targetHeight
  );
  return {
    task: "image_edit",
    model: spec.id,
    prompt,
    takes: 1,
    aspect,
    inputs
  };
}

export async function buildTextToVideoBody(
  ctx: SunoTabContext,
  ops: SunoVisualTabOps,
  params: TextToVideoParams,
  spec: SunoVideoModelSpec
): Promise<SunoVisualGenerationBody> {
  const prompt = params.prompt?.trim() ?? "";
  if (!prompt) {
    throw new Error("Suno textToVideo requires a non-empty prompt");
  }
  if (prompt.length > spec.maxPromptChars) {
    throw new Error(
      `Suno video prompt exceeds ${spec.maxPromptChars} characters for ${spec.id} (got ${prompt.length})`
    );
  }
  const inputs: SunoVisualInput[] = [];
  if (Array.isArray(params.references) && params.references.length > 0) {
    for (const ref of params.references.slice(0, spec.maxReferenceImages)) {
      if (ref.image && ref.image.byteLength > 0) {
        const mime = sniffImageMime(ref.image) ?? "image/png";
        const assetId = await uploadSunoVisualAsset(ctx, ops, ref.image, mime);
        inputs.push({ ref: assetId, role: "reference" });
      }
    }
  }
  const resolution =
    params.resolution && spec.resolutions.includes(params.resolution)
      ? params.resolution
      : spec.defaultResolution;
  const body: SunoVisualGenerationBody = {
    task: "text_to_video",
    model: spec.id,
    prompt,
    takes: 1,
    aspect: resolveSunoVisualAspect(params.aspectRatio, spec.aspectRatios, "16:9"),
    durationSec: resolveSunoVideoDuration(params.durationSeconds, spec),
    resolution
  };
  if (inputs.length > 0) {
    body.inputs = inputs;
  }
  return body;
}

export async function buildImageToVideoBody(
  ctx: SunoTabContext,
  ops: SunoVisualTabOps,
  image: Uint8Array,
  params: ImageToVideoParams,
  spec: SunoVideoModelSpec
): Promise<SunoVisualGenerationBody> {
  if (!image || image.byteLength === 0) {
    throw new Error("Suno imageToVideo requires a non-empty start image");
  }
  const prompt = params.prompt?.trim() ?? "";
  if (prompt.length > spec.maxPromptChars) {
    throw new Error(
      `Suno video prompt exceeds ${spec.maxPromptChars} characters for ${spec.id} (got ${prompt.length})`
    );
  }
  const startMime = sniffImageMime(image) ?? "image/png";
  const startAssetId = await uploadSunoVisualAsset(ctx, ops, image, startMime);
  const inputs: SunoVisualInput[] = [{ ref: startAssetId, role: "first_frame" }];

  if (params.endImage && params.endImage.byteLength > 0) {
    const endMime = sniffImageMime(params.endImage) ?? "image/png";
    const endAssetId = await uploadSunoVisualAsset(ctx, ops, params.endImage, endMime);
    inputs.push({ ref: endAssetId, role: "last_frame" });
  }
  if (Array.isArray(params.references) && params.references.length > 0) {
    for (const ref of params.references.slice(0, spec.maxReferenceImages)) {
      if (ref.image && ref.image.byteLength > 0) {
        const mime = sniffImageMime(ref.image) ?? "image/png";
        const assetId = await uploadSunoVisualAsset(ctx, ops, ref.image, mime);
        inputs.push({ ref: assetId, role: "reference" });
      }
    }
  }
  const resolution =
    params.resolution && spec.resolutions.includes(params.resolution)
      ? params.resolution
      : spec.defaultResolution;
  return {
    task: "image_to_video",
    model: spec.id,
    prompt,
    takes: 1,
    aspect: resolveSunoVisualAspect(params.aspectRatio, spec.aspectRatios, "16:9"),
    durationSec: resolveSunoVideoDuration(params.durationSeconds, spec),
    resolution,
    inputs
  };
}

export async function buildExtendVideoBody(
  ctx: SunoTabContext,
  ops: SunoVisualTabOps,
  video: Uint8Array,
  params: ExtendVideoParams,
  spec: SunoVideoModelSpec
): Promise<SunoVisualGenerationBody> {
  if (!video || video.byteLength === 0) {
    throw new Error("Suno extendVideo requires non-empty source video bytes");
  }
  if (params.mode === "start") {
    throw new Error("Suno extends videos forward only; mode 'start' is not supported");
  }
  const prompt = params.prompt?.trim() ?? "";
  if (prompt.length > spec.maxPromptChars) {
    throw new Error(
      `Suno video prompt exceeds ${spec.maxPromptChars} characters for ${spec.id} (got ${prompt.length})`
    );
  }
  const videoMime = sniffVideoMime(video);
  const sourceAssetId = await uploadSunoVisualAsset(ctx, ops, video, videoMime);
  return {
    task: "extend",
    model: spec.id,
    prompt,
    takes: 1,
    aspect: spec.aspectRatios.includes("16:9") ? "16:9" : (spec.aspectRatios[0] ?? "16:9"),
    durationSec: resolveSunoVideoDuration(params.durationSeconds, spec),
    resolution: spec.defaultResolution,
    inputs: [{ ref: sourceAssetId, role: "source" }]
  };
}

export const SUNO_VISUAL_TIMEOUTS = {
  image: VISUAL_IMAGE_TIMEOUT_MS,
  video: VISUAL_VIDEO_TIMEOUT_MS
} as const;
