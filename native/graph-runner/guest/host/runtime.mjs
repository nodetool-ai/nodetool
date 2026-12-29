// @nodetool-ai/runtime for the guest. Pure functions node code imports come
// from the real package modules (prefixed `guest-real:`, which guest/build.mjs
// resolves to the package itself). Functions that need the machine go
// through the host capabilities: files and directories through fs.mjs,
// asset storage, secrets and http through context.mjs and media-fetch.mjs.
// Exports the guest lacks are absent; the parity profile names them.
import { isGpuTextureImage } from "@nodetool-ai/protocol";
import { loadMediaRefBytes as loadReal } from "guest-real:@nodetool-ai/runtime/media-ref-bytes";
import { isSvgBytes, sniffImageMime } from "guest-real:@nodetool-ai/runtime/providers/image-mime.js";
import { mp4DurationSeconds } from "guest-real:@nodetool-ai/runtime/providers/video-duration.js";
import { fetchExternalMedia } from "./media-fetch.mjs";
import { probeDurationSec } from "./media-native.mjs";
import { loadSharp } from "./sharp.mjs";
import * as fs from "./fs.mjs";
import * as os from "./os.mjs";
import * as path from "./path.mjs";
import { LocalWorkspace } from "./workspace.mjs";
import {
  NestedFolders,
  WorkspaceReservedPathError,
  isReservedWorkspaceKey
} from "guest-real:@nodetool-ai/runtime-core/workspace.js";

export { encodeBase64, isAbsoluteFilePath } from "guest-real:@nodetool-ai/runtime/media-ref-bytes";
export {
  assetRefToPromptToken,
  classifyAssetToken,
  classifyTextToken,
  expandAssetReferences,
  expandEntityRefs,
  expandEntitiesForGeneration,
  findAssetRefs,
  findImageAssetRefs,
  findTextAssetRefs,
  inlineTextAssetRefs,
  mapPromptAssetsToInputs,
  stripAssetRefs
} from "guest-real:@nodetool-ai/runtime/prompt-asset-refs";
export { resolveEntities } from "guest-real:@nodetool-ai/runtime/entities";
export { zodToJsonSchema } from "@nodetool-ai/protocol/zod-schema";
export { WEB_SEARCH_TOOL_NAME } from "guest-real:@nodetool-ai/runtime/providers/types.js";
export {
  detectImageMime,
  extForImageMime,
  IMAGE_MIME_TO_EXT,
  isSvgBytes,
  sniffImageMime,
  SVG_MIME
} from "guest-real:@nodetool-ai/runtime/providers/image-mime.js";
export { sniffAudioMime, sniffAudioMimeOrNull } from "guest-real:@nodetool-ai/runtime/providers/audio-mime.js";
export { sniffMedia, sniffMediaMime, MEDIA_KINDS } from "guest-real:@nodetool-ai/runtime/providers/media-mime.js";
export { imageRefFromBytes } from "guest-real:@nodetool-ai/runtime/providers/image-ref.js";
export { extractJson, messageText } from "guest-real:@nodetool-ai/runtime/providers/structured-output.js";
export { MINIMAX_H3_IMAGE_MODELS, minimaxImageData } from "guest-real:@nodetool-ai/runtime/providers/minimax-image.js";
export { RecoverableNodeError, isRecoverableNodeError } from "guest-real:@nodetool-ai/runtime/recoverable-node-error.js";
export { HostError, isHostError } from "guest-real:@nodetool-ai/runtime-core/host";
export { VariableChannel } from "guest-real:@nodetool-ai/runtime/variable-channel.js";
export { getCostReconciler, registerCostReconciler } from "guest-real:@nodetool-ai/runtime/cost-reconciler.js";
export { registerWebhookWait } from "guest-real:@nodetool-ai/runtime/providers/kie-webhook-registry.js";
export { GuestContext as ProcessingContext, MemoryCache } from "./context.mjs";
export { fetchExternalMedia, safeFetch } from "./media-fetch.mjs";
export { connectPythonBridgeForGraph, resolvePythonNodeExecutor } from "./python.mjs";

/**
 * As loadMediaRefBytes in @nodetool-ai/runtime. `file:` URIs and absolute
 * paths read through the guest fs, inside the granted directories only, and
 * http(s) goes through the host's media fetch policy. A refused or failed
 * read is null, as in the original.
 */
export async function loadMediaRefBytes(value, context, options = {}) {
  if (isGpuTextureImage(value)) {
    try {
      const id = value.texture?.gpu;
      const hostGpu = globalThis.__host?.gpu;
      if (typeof id !== "number" || typeof hostGpu?.readback !== "function") return null;
      const result = hostGpu.readback(id);
      if (!result?.rgba) return null;
      const png = await encodeRawRgbaToPng(result.rgba, value.width, value.height);
      return png.byteLength > 0 ? png : null;
    } catch {
      return null;
    }
  }
  return loadReal(value, context, { fetchHttp: fetchHttpOrNull, ...options });
}

/**
 * As readCredentialEnv in @nodetool-ai/runtime. The guest runs one owner's
 * graph and never serves the cloud's users, so the server credential gate is
 * open, and the value comes from the environment the host passes in.
 */
export function readCredentialEnv(key) {
  const value = globalThis.process?.env?.[key];
  return value ? value : undefined;
}

async function fetchHttpOrNull(uri) {
  try {
    const response = await fetchExternalMedia(uri);
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

export {
  isToolCall,
  isProviderStop,
  isProviderMessageEvent,
  isProviderSessionUpdate
} from "guest-real:@nodetool-ai/runtime/providers/types.js";
export { ACTIVE_MODEL_CONTEXT_KEY, mediaResolverFor } from "guest-real:@nodetool-ai/runtime/active-model.js";
export { countTokens, estimatePromptTokens } from "guest-real:@nodetool-ai/runtime/token-counter.js";
export { RECOMMENDED_MODELS } from "guest-real:@nodetool-ai/runtime/recommended-models.js";
export { isProviderGenerationsUnsupported } from "guest-real:@nodetool-ai/runtime/providers/provider-generations.js";
export { objectTrackingRequestSchema, parseObjectTrackingResult } from "guest-real:@nodetool-ai/runtime/providers/object-tracking.js";
export { withSpan, withAgentSpanGen } from "guest-real:@nodetool-ai/runtime/tracing-helpers.js";
export { calculateChatCost } from "guest-real:@nodetool-ai/runtime/providers/cost-calculator.js";
export { generateStructured } from "guest-real:@nodetool-ai/runtime/providers/structured-output.js";
export { runNativeWebSearch } from "guest-real:@nodetool-ai/runtime/providers/native-web-search.js";
export function openNodeWebSocket() {
  throw new Error("Direct WebSocket is unavailable in the native runner; use context.getProvider()");
}
export { imageModelSupportsTask, imageModelTasks } from "guest-real:@nodetool-ai/runtime/image-model-tasks.js";
export { downloadWithRetry, fetchWithRetry, sleep } from "guest-real:@nodetool-ai/runtime/providers/http-transport.js";
export { parseWithTypeCoercion } from "@nodetool-ai/protocol/zod-schema";
export { budgetFromContext, createRunBudget, createSemaphore, isRunBudget } from "guest-real:@nodetool-ai/runtime/turn-budget.js";
export { BaseProvider } from "guest-real:@nodetool-ai/runtime/providers/base-provider.js";
export { creditBlockReason } from "guest-real:@nodetool-ai/runtime/providers/provider-credits.js";
export {
  RESERVED_WORKSPACE_DIR,
  WorkspacePathError,
  WorkspaceReservedPathError,
  setProjectFolderResolver
} from "guest-real:@nodetool-ai/runtime-core/workspace.js";

export { PERMISSION_GATE_CONTEXT_KEY } from "guest-real:@nodetool-ai/runtime/permission-gate.js";
export { getRunTraceScope, withRunTrace, recordTraceEvent } from "guest-real:@nodetool-ai/runtime/run-trace-context.js";
export { stringifyTraceContent } from "guest-real:@nodetool-ai/runtime/run-trace-serialization.js";
export { getProviderStreamTrace } from "guest-real:@nodetool-ai/runtime/providers/loop-tracing.js";
export { getProviderCacheVersion } from "guest-real:@nodetool-ai/runtime/provider-cache.js";
export { isChunk } from "@nodetool-ai/protocol";

export {
  DEFAULT_YT_DLP_FORMAT,
  selectedYtDlpFormats,
  splitYtDlpFormat
} from "guest-real:@nodetool-ai/runtime/yt-dlp-format.js";
export { HostBinaryMissingError, runHostBinary } from "./exec.mjs";
export { loadSharp as loadSharpOrThrow };
export { loadCanvas } from "./canvas.mjs";
export { getTracer } from "guest-real:@nodetool-ai/runtime/telemetry.js";
export { suppressRunTraceContent } from "guest-real:@nodetool-ai/runtime/run-trace-context.js";

// The native guest supplies model interfaces per run on GuestContext rather
// than through a process-wide server global, so host defaults are always null.
export function getDefaultModelInterfaces() {
  return null;
}
export {
  APPROVAL_DECISIONS,
  decidePermission,
  grantsStandingApproval,
  headlessDenialReason,
  headlessGate,
  isApprovingDecision,
  isPreapproved,
  recordStandingApproval
} from "guest-real:@nodetool-ai/runtime/permission-gate.js";

export * from "./media-native.mjs";
export {
  ClipEditInputError,
  MAX_CLIP_EDIT_DURATION_SECONDS,
  MAX_CLIP_EDIT_FPS,
  MAX_CLIP_EDIT_FRAMES,
  MAX_CLIP_EDIT_RETIME_FACTOR,
  composeClipEdits,
  fitClipEditResult
} from "./compose-clip-edits.mjs";

export { isBlockedIpLiteral, isSafePublicHttpsUrl } from "guest-real:@nodetool-ai/runtime/providers/safe-url.js";

// As ensureRunFile and saveRunFileAsset in @nodetool-ai/runtime, which share
// a file with the project folder only when the run's workspace is that
// folder. The native runner keeps no project folders, so the file always goes
// to the run's workspace (the files capability) and the asset, when there is
// one, to the assets capability. The runtime's own module would bring the
// whole runtime-core package into the bundle for a resolver that is never
// installed here.
export async function ensureRunFile(context, bytes, path, contentType) {
  if (!context.workspace) return null;
  await context.workspace.write(path, bytes, contentType);
  return path;
}

// Host-confined local workspace over `__host.files` (`fs.mjs`) for helpers
// such as `assertSaveTargetIsOwn` that inspect nested-folder markers inside a
// granted directory.
export function createLocalWorkspace(root) {
  return new LocalWorkspace(root);
}

export async function saveRunFileAsset(context, bytes, opts) {
  let assetId = null;
  let assetError;
  if (context.hasModelInterface?.("createAsset")) {
    try {
      const created = await context.createAsset({
        name: opts.name,
        contentType: opts.contentType,
        content: bytes,
        path: opts.path,
        metadata: opts.metadata ?? null
      });
      assetId = typeof created?.id === "string" && created.id ? created.id : null;
    } catch (error) {
      assetError = error instanceof Error ? error.message : String(error);
    }
  }
  const path = await ensureRunFile(context, bytes, opts.path, opts.contentType);
  const saved = { asset_id: assetId, path };
  if (assetError !== undefined) saved.asset_error = assetError;
  return saved;
}

// As assertLocalPathIsOwn in @nodetool-ai/runtime-core: a path inside the
// run's folder may not be the reserved `.nodetool/` directory or lie in the
// folder of another project, whether it is spelled that way or reaches it
// through a link. A path outside the folder is not judged here. The real
// module needs node:fs at load, which the guest does not bundle, so this
// asks the same rule through the guest's fs and the workspace's
// isNestedFolder.
function keyWithin(root, target) {
  const inside = path.relative(path.resolve(root), path.resolve(target));
  if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) return null;
  return inside.split(path.sep).join("/");
}

export async function assertLocalPathIsOwn(workspace, root, target, shown = target) {
  const key = keyWithin(root, target);
  if (key === null) return;
  const nested = new NestedFolders(workspace);
  const refuse = async (candidate) => {
    if (isReservedWorkspaceKey(candidate)) throw new WorkspaceReservedPathError(shown);
    if (await nested.covers(candidate)) throw new WorkspaceReservedPathError(shown, "nested");
  };
  await refuse(key);
  // The same question for where the path really is, links resolved.
  let realKey = null;
  try {
    realKey = keyWithin(fs.realpathSync(root), fs.realpathSync(target));
  } catch {
    // Nothing is there yet to be a link.
  }
  if (realKey !== null && realKey !== key) await refuse(realKey);
}

// The server caps concurrent timeline renders across jobs. The native runner
// renders inside its own run, so the guest honours the signal and renders.
export async function withTimelineRenderSlot(render, signal) {
  signal?.throwIfAborted();
  return await render();
}

/**
 * As probeVideoDurationSeconds in @nodetool-ai/runtime: reads MP4 mvhd in
 * memory when possible, else probes through the host's media capability.
 * Accepts either video bytes or a granted file path, and either an AbortSignal
 * or `{ signal }`.
 */
export async function probeVideoDurationSeconds(bytesOrPath, signalOrOptions) {
  const signal =
    signalOrOptions && typeof signalOrOptions === "object" && "aborted" in signalOrOptions
      ? signalOrOptions
      : signalOrOptions?.signal;
  signal?.throwIfAborted?.();
  if (typeof bytesOrPath === "string") {
    const durationSec = await probeDurationSec(bytesOrPath, { signal });
    return durationSec !== null && durationSec > 0 ? durationSec : null;
  }
  if (!(bytesOrPath instanceof Uint8Array)) {
    throw new TypeError("probeVideoDurationSeconds requires video bytes or a file path");
  }
  const mp4Duration = mp4DurationSeconds(bytesOrPath);
  if (mp4Duration !== null) {
    signal?.throwIfAborted?.();
    return mp4Duration;
  }
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "nodetool-probe-"));
  const filePath = path.join(dir, "input.bin");
  try {
    await fs.promises.writeFile(filePath, bytesOrPath);
    const durationSec = await probeDurationSec(filePath, { signal });
    return durationSec !== null && durationSec > 0 ? durationSec : null;
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const SVG_REFERENCE_OPENER = /(url\(|(?:xlink:)?href\s*=\s*)/i;
const MAX_SVG_REFERENCE_VALUE = 2048;
const SVG_VALUE_END = new Set([")", '"', "'", ">", " ", "\t", "\n", "\r", "\f"]);
const MAX_SVG_BYTES = 8 * 1024 * 1024;
const SVG_FALLBACK_SIDE = 1024;
const MAX_SVG_RASTER_SIDE = 4096;
export const SVG_GENERATION_SIDE = 2048;

function svgReferenceValue(piece) {
  let i = 0;
  while (i < piece.length && " \t\n\r\f".includes(piece[i])) i++;
  if (piece[i] === '"' || piece[i] === "'") i++;
  const start = i;
  const limit = Math.min(piece.length, start + MAX_SVG_REFERENCE_VALUE);
  while (i < limit && !SVG_VALUE_END.has(piece[i])) i++;
  return piece.slice(start, i);
}

function firstExternalSvgReference(markup) {
  const parts = markup.split(SVG_REFERENCE_OPENER);
  for (let i = 2; i < parts.length; i += 2) {
    const value = svgReferenceValue(parts[i]);
    if (value && !value.startsWith("#") && !value.slice(0, 5).toLowerCase().startsWith("data:")) {
      return value;
    }
  }
  return null;
}

function parseSvgIntrinsicSize(markup) {
  const openTag = /<svg\b([^>]*)>/i.exec(markup)?.[1] ?? "";
  const attr = (name) => {
    const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(openTag);
    return match ? (match[1] ?? match[2] ?? "").trim() : "";
  };
  const lengthPx = (raw) => {
    if (!raw || raw.endsWith("%")) return 0;
    const value = Number.parseFloat(raw);
    return Number.isFinite(value) && value > 0 ? value : 0;
  };
  let width = lengthPx(attr("width"));
  let height = lengthPx(attr("height"));
  if (!(width > 0 && height > 0)) {
    const vb = attr("viewBox").split(/[\s,]+/).map(Number);
    if (vb.length === 4 && vb[2] > 0 && vb[3] > 0 && Number.isFinite(vb[2]) && Number.isFinite(vb[3])) {
      width ||= vb[2];
      height ||= vb[3];
    }
  }
  return { width, height };
}

function pngDimensions(bytes) {
  if (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
  }
  return null;
}

/**
 * As rasterizeSvg in @nodetool-ai/runtime: screens out external references and
 * rasterizes SVG bytes to PNG through `__host.image.rasterizeSvg`.
 */
export async function rasterizeSvg(input, opts = {}) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError("rasterizeSvg requires SVG bytes or markup");
  }
  if (bytes.byteLength > MAX_SVG_BYTES) {
    throw new Error(
      `SVG is ${bytes.byteLength} bytes, over the ${MAX_SVG_BYTES}-byte limit for rasterization.`
    );
  }
  const markup = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const external = firstExternalSvgReference(markup);
  if (external !== null) {
    throw new Error(
      `Refusing to render an SVG that references "${external}". ` +
        `The renderer would fetch it from this host's filesystem or network. ` +
        `Inline the resource as a data: URI, or drop the reference.`
    );
  }
  const image = globalThis.__host?.image;
  if (typeof image?.rasterizeSvg !== "function") {
    throw new Error("SVG rasterization is unavailable: host image.rasterizeSvg is not installed");
  }

  let width = typeof opts.width === "number" && opts.width > 0 ? Math.round(opts.width) : 0;
  let height = typeof opts.height === "number" && opts.height > 0 ? Math.round(opts.height) : 0;
  let density = typeof opts.density === "number" && opts.density > 0 ? opts.density : 72;

  if (!(width > 0 || height > 0)) {
    const intrinsic = parseSvgIntrinsicSize(markup);
    const srcSide = Math.max(intrinsic.width, intrinsic.height);
    const targetMin = Math.min(opts.minSide ?? SVG_FALLBACK_SIDE, MAX_SVG_RASTER_SIDE);
    const targetMax = opts.maxSide && opts.maxSide > 0
      ? Math.min(opts.maxSide, MAX_SVG_RASTER_SIDE)
      : MAX_SVG_RASTER_SIDE;
    if (srcSide > 0) {
      let scale = srcSide < targetMin ? targetMin / srcSide : 1;
      if (srcSide * scale > targetMax) scale = targetMax / srcSide;
      width = Math.max(1, Math.round(intrinsic.width * scale));
      height = Math.max(1, Math.round(intrinsic.height * scale));
      if (opts.density === undefined) density = Math.max(72, Math.ceil(72 * scale));
    } else {
      const side = Math.min(targetMin, targetMax);
      width = side;
      height = side;
    }
  }

  const rawPng = await image.rasterizeSvg(bytes, width, height, density);
  const data = rawPng instanceof Uint8Array ? rawPng : new Uint8Array(rawPng);
  const dims = pngDimensions(data) ?? (typeof image.info === "function" ? image.info(data) : null);
  return {
    data,
    width: dims?.width ?? width,
    height: dims?.height ?? height
  };
}

/**
 * As rasterizeSvgInput in @nodetool-ai/runtime: raster bytes pass through,
 * SVG bytes are rasterized to PNG via rasterizeSvg.
 */
export async function rasterizeSvgInput(bytes) {
  if (sniffImageMime(bytes) !== null || !isSvgBytes(bytes)) return bytes;
  const { data } = await rasterizeSvg(bytes, {
    minSide: SVG_GENERATION_SIDE,
    maxSide: SVG_GENERATION_SIDE
  });
  return data;
}

/**
 * As encodeRawRgbaToPng in @nodetool-ai/runtime: encodes straight-alpha RGBA8
 * pixels to PNG bytes via `__host.image.encodePngAsync`. Empty input returns
 * an empty Uint8Array.
 */
export async function encodeRawRgbaToPng(data, width, height) {
  if (!(data instanceof Uint8Array)) {
    if (ArrayBuffer.isView(data)) {
      data = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    } else {
      throw new TypeError("encodeRawRgbaToPng requires RGBA bytes");
    }
  }
  if (data.byteLength === 0 || width === 0 || height === 0) {
    return new Uint8Array();
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(
      `encodeRawRgbaToPng requires positive integer dimensions (got ${width}x${height})`
    );
  }
  if (data.byteLength !== width * height * 4) {
    throw new RangeError(
      `encodeRawRgbaToPng expected ${width * height * 4} RGBA bytes for ${width}x${height} (got ${data.byteLength})`
    );
  }
  const image = globalThis.__host?.image;
  if (typeof image?.encodePngAsync !== "function") {
    throw new Error("PNG encoding is unavailable: host image.encodePngAsync is not installed");
  }
  const encoded = await image.encodePngAsync(data, width, height);
  return encoded instanceof Uint8Array ? encoded : new Uint8Array(encoded);
}

/**
 * As extractImageRegion in @nodetool-ai/runtime: decodes encoded image bytes,
 * optionally crops to a clamped pixel `region` and/or downscales so the
 * longest side fits `maxSide`, then re-encodes to PNG.
 */
export async function extractImageRegion(bytes, opts = {}) {
  const options = opts ?? {};
  const inputBytes =
    bytes instanceof Uint8Array
      ? bytes
      : ArrayBuffer.isView(bytes)
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : null;
  if (!inputBytes) {
    throw new TypeError("extractImageRegion requires image bytes");
  }
  const imageHost = globalThis.__host?.image;
  if (typeof imageHost?.metadata !== "function" || typeof imageHost?.transform !== "function") {
    return {
      data: inputBytes,
      mimeType: options.sourceMime || "image/png",
      width: 0,
      height: 0
    };
  }
  const sharp = await loadSharp();
  let pipeline = sharp(inputBytes, { failOn: "none" });
  const meta = await pipeline.metadata();
  const srcW = meta.width ?? 0;
  const srcH = meta.height ?? 0;

  const region = options.region;
  if (region) {
    const left = Math.max(0, Math.min(Math.floor(region.x), Math.max(0, srcW - 1)));
    const top = Math.max(0, Math.min(Math.floor(region.y), Math.max(0, srcH - 1)));
    const maxW = srcW ? srcW - left : Math.floor(region.width);
    const maxH = srcH ? srcH - top : Math.floor(region.height);
    const width = Math.max(1, Math.min(Math.floor(region.width), maxW));
    const height = Math.max(1, Math.min(Math.floor(region.height), maxH));
    pipeline = pipeline.extract({ left, top, width, height });
  }

  if (options.maxSide && options.maxSide > 0) {
    pipeline = pipeline.resize({
      width: options.maxSide,
      height: options.maxSide,
      fit: "inside",
      withoutEnlargement: true
    });
  }

  const { data, info } = await pipeline.png().toBuffer({ resolveWithObject: true });
  return {
    data: new Uint8Array(data),
    mimeType: "image/png",
    width: info.width,
    height: info.height
  };
}
