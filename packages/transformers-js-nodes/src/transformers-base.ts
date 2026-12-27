import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import {
  createLogger,
  importOptionalModule,
  resolveHfEndpoint
} from "@nodetool-ai/config";
import { parseWavBytes } from "@nodetool-ai/audio-nodes";
import { loadMediaRefBytes } from "@nodetool-ai/runtime";
import { decodeAudioToPcm } from "@nodetool-ai/runtime/media";
import { missingRuntimePackageError } from "@nodetool-ai/protocol";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { ModelCache, type DisposableModel } from "./model-cache.js";
import { getTransformersJsCacheDir } from "./cache-dir.js";
import { trackModelLoad } from "./model-load-progress.js";
import { recommendedDtypeFor, textGenerationTaskFor } from "./recommended-models.js";
import type { MusicgenModel, MusicgenTokenizer } from "./music-shared.js";
import type { JanusModel, JanusProcessor } from "./janus-shared.js";
import { resampleLinear } from "./wav.js";

const log = createLogger("transformers-js");

/**
 * Shared helpers for Transformers.js nodes.
 *
 * The `@huggingface/transformers` package is loaded lazily so the rest of the
 * package can be imported, type-checked and registered even when the optional
 * runtime dependency is not installed (the `pipeline()` call will throw a
 * descriptive error at execution time instead).
 */

/**
 * `pipeline()` builds a callable whose input and output shapes depend entirely
 * on the task string, so the caller names the call signature it expects.
 */
type PipelineFn = <TPipeline>(
  task: string,
  model?: string,
  options?: Record<string, unknown>
) => Promise<TPipeline>;

/**
 * A decoded image as Transformers.js represents it. NodeTool builds one and
 * hands it straight to a pipeline; the fields are the library's own.
 */
export type RawImage = {
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
  channels: number;
};

/**
 * An opaque helper object constructed from the Transformers.js module and
 * passed back to it (a streamer, a stopping criterion) without being inspected.
 */
export type TransformersHandle = object;

type TransformersEnv = {
  cacheDir?: string;
  /** Hub host models are fetched from, with a trailing slash. */
  remoteHost?: string;
  allowRemoteModels?: boolean;
  allowLocalModels?: boolean;
};

/** One tensor of a CLIP encoder's output. */
export interface ClipTensor {
  dims: number[];
  tolist(): number[][];
}

/** The tensors a CLIP tokenizer or image processor makes and an encoder reads. */
export type ClipInputs = Record<string, unknown>;

export type ClipTokenizer = (
  texts: string[],
  options: { padding: boolean; truncation: boolean }
) => ClipInputs;
export type ClipImageProcessor = (images: RawImage[]) => Promise<ClipInputs>;

interface ClipModel {
  dispose?(): Promise<void>;
}
export interface ClipTextModel extends ClipModel {
  (inputs: ClipInputs): Promise<{ text_embeds: ClipTensor }>;
}
export interface ClipVisionModel extends ClipModel {
  (inputs: ClipInputs): Promise<{ image_embeds: ClipTensor }>;
}

type Pretrained<T> = {
  from_pretrained(repoId: string, options: Record<string, unknown>): Promise<T>;
};

type TransformersModule = {
  pipeline: PipelineFn;
  /**
   * The four classes CLIP embeddings load through. The feature-extraction
   * pipelines return CLIP's unprojected hidden states, which text and images
   * do not share.
   */
  CLIPTokenizer?: Pretrained<ClipTokenizer>;
  CLIPImageProcessor?: Pretrained<ClipImageProcessor>;
  CLIPTextModelWithProjection?: Pretrained<ClipTextModel>;
  CLIPVisionModelWithProjection?: Pretrained<ClipVisionModel>;
  env?: TransformersEnv;
  RawImage?: {
    fromBlob(blob: Blob): Promise<RawImage>;
    fromURL(url: string): Promise<RawImage>;
  };
  TextStreamer?: new (
    tokenizer: unknown,
    options?: {
      skip_prompt?: boolean;
      skip_special_tokens?: boolean;
      callback_function?: (text: string) => void;
      token_callback_function?: (tokens: unknown) => void;
    }
  ) => TransformersHandle;
  InterruptableStoppingCriteria?: new () => {
    interrupt(): void;
  };
  /** The two classes MusicGen loads through; it has no pipeline. */
  AutoTokenizer?: {
    from_pretrained(
      repoId: string,
      options: Record<string, unknown>
    ): Promise<MusicgenTokenizer>;
  };
  MusicgenForConditionalGeneration?: {
    from_pretrained(
      repoId: string,
      options: Record<string, unknown>
    ): Promise<MusicgenModel>;
  };
  /** The two classes Janus text-to-image loads through; it has no pipeline. */
  AutoProcessor?: {
    from_pretrained(
      repoId: string,
      options: Record<string, unknown>
    ): Promise<JanusProcessor>;
  };
  MultiModalityCausalLM?: {
    from_pretrained(
      repoId: string,
      options: Record<string, unknown>
    ): Promise<JanusModel>;
  };
};

let cachedModule: Promise<TransformersModule> | null = null;
let remoteHostOverride: string | null = null;

/** The Hub host transformers.js downloads from, without a trailing slash. */
export function getTransformersJsHubEndpoint(): string {
  return resolveHfEndpoint(remoteHostOverride);
}

/** transformers.js joins `remoteHost` and the file path, so it needs a trailing slash. */
function transformersRemoteHost(): string {
  return `${getTransformersJsHubEndpoint()}/`;
}

/**
 * Point model downloads at a Hub host, such as a mirror from the user's stored
 * `HF_ENDPOINT` setting. `null` reverts to `HF_ENDPOINT` from the environment,
 * else the public Hub. Applies to the loaded module and to later loads.
 */
export async function setTransformersJsRemoteHost(endpoint: string | null): Promise<void> {
  remoteHostOverride = endpoint?.trim() || null;
  if (!cachedModule) return;
  try {
    const mod = await cachedModule;
    if (mod.env) mod.env.remoteHost = transformersRemoteHost();
  } catch {
    // The module failed to load. The next load applies the host.
  }
}
// The cache directory lives in its own module, so model-load-progress.ts can
// read it without importing this file.
export { getTransformersJsCacheDir, setTransformersJsCacheDir } from "./cache-dir.js";

/**
 * Lazily import `@huggingface/transformers`. Cached after first load.
 *
 * On first load we point `env.cacheDir` at the resolved Nodetool cache
 * directory (default: `<data-dir>/transformers-js-cache`) and ensure the
 * directory exists. This keeps downloaded ONNX models in a predictable,
 * persistent location instead of a transient `./.cache` next to cwd.
 *
 * Throws a clear error if the package is not installed.
 */
export async function loadTransformers(): Promise<TransformersModule> {
  if (!cachedModule) {
    cachedModule = (async () => {
      let mod: TransformersModule;
      try {
        // Use a variable so bundlers don't try to resolve at build time.
        mod = await importOptionalModule<TransformersModule>(
          "@huggingface/transformers"
        );
      } catch (err) {
        // Forget the failure so an install takes effect without a restart.
        cachedModule = null;
        throw missingRuntimePackageError("@huggingface/transformers", "transformers-js", err);
      }

      const cacheDir = getTransformersJsCacheDir();
      try {
        await fs.mkdir(cacheDir, { recursive: true });
      } catch {
        // Permissions/IO failures here are non-fatal — Transformers.js will
        // surface a clearer error on the first download attempt.
      }
      if (mod.env) {
        mod.env.cacheDir = cacheDir;
        mod.env.allowRemoteModels = true;
        mod.env.allowLocalModels = true;
        mod.env.remoteHost = transformersRemoteHost();
      }

      return mod;
    })();
  }
  return cachedModule;
}

/**
 * Override the loaded transformers module. Intended for tests so they can
 * stub `pipeline` and `RawImage` without installing the
 * heavyweight optional dependency.
 */
export function __setTransformersModuleForTesting(
  fake: TransformersModule | null
): void {
  cachedModule = fake ? Promise.resolve(fake) : null;
  pipelineCache.clear();
}

type PipelineCacheKey = string;

/** Loaded pipelines kept resident; idle extras are evicted and disposed. */
const MAX_CACHED_PIPELINES = 4;

const pipelineCache = new ModelCache<object>(MAX_CACHED_PIPELINES, (pipeline) =>
  (pipeline as DisposableModel).dispose?.()
);

interface PipelineOptions {
  task: string;
  model?: string;
  dtype?: string;
  device?: string;
  revision?: string;
}

/**
 * Build (or reuse) a Transformers.js pipeline for the given task/model.
 *
 * A load with no dtype uses the one the recommended list pins for the model,
 * if any. Pipelines are cached by their (task, model, dtype, device, revision)
 * tuple.
 * Loading large models is expensive, so reusing pipelines across invocations
 * is essential for sensible performance. The cache keeps the most recently
 * used pipelines and disposes idle ones beyond `MAX_CACHED_PIPELINES`.
 *
 * Each task has its own call signature, so the caller names the one it expects.
 */
export async function getPipeline<TPipeline extends object>(
  options: PipelineOptions
): Promise<TPipeline> {
  const { model, revision } = options;
  const task = options.task === "text-generation" && model
    ? textGenerationTaskFor(model)
    : options.task;
  const dtype = options.dtype ?? (model ? recommendedDtypeFor(model) : undefined);
  const device = resolveDevice(options.device);
  const key: PipelineCacheKey = JSON.stringify([
    task,
    model ?? null,
    dtype ?? null,
    device ?? null,
    revision ?? null
  ]);
  const entry = pipelineCache.get(key, async () => {
    const transformers = await loadTransformers();
    const pipelineOptions: Record<string, unknown> = {};
    if (dtype) pipelineOptions.dtype = dtype;
    if (device) pipelineOptions.device = device;
    if (revision) pipelineOptions.revision = revision;
    if (!model) {
      // The task's default model: there is no repo to report the load under.
      return transformers.pipeline<TPipeline>(task, model, pipelineOptions);
    }
    return trackModelLoad(model, (progress_callback) =>
      transformers.pipeline<TPipeline>(task, model, {
        ...pipelineOptions,
        progress_callback
      })
    );
  });
  // SAFETY: the cache key encodes task, model, dtype, device and revision, so
  // an entry can only be the pipeline built for exactly these options. The
  // `@huggingface/transformers` module ships no types for it, so `TPipeline`
  // is the caller's declaration of that task's documented call signature.
  return entry as Promise<TPipeline>;
}

/** Reset the pipeline cache. Intended for tests. */
export function clearPipelineCache(): void {
  pipelineCache.clear();
}

export const DTYPE_VALUES = [
  "auto",
  "fp32",
  "fp16",
  "q8",
  "int8",
  "uint8",
  "q4",
  "bnb4",
  "q4f16"
];

export const DEVICE_VALUES = ["auto", "cpu", "wasm", "webgpu", "cuda", "dml"];

/**
 * The devices onnxruntime-node offers transformers.js in this process: CPU
 * everywhere, DirectML on Windows, CUDA on Linux x64. `wasm` and `webgpu`
 * exist only in browsers.
 */
function nodeSupportedDevices(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string[] {
  const devices = ["cpu"];
  if (platform === "win32") devices.push("dml");
  if (platform === "linux" && arch === "x64") devices.push("cuda");
  return devices;
}

/**
 * Map a requested device to one transformers.js can use in Node. An
 * unsupported device (such as `webgpu`) makes the library throw
 * "Unsupported device", so fall back to its CPU default with a warning.
 */
export function resolveDevice(
  device: string | undefined,
  platform?: NodeJS.Platform,
  arch?: string
): string | undefined {
  if (!device) return undefined;
  const supported = nodeSupportedDevices(platform, arch);
  if (supported.includes(device)) return device;
  log.warn(
    'Device "%s" is not available to Transformers.js in Node (supported: %s). Using CPU.',
    device,
    supported.join(", ")
  );
  return undefined;
}

/**
 * Translate the user-facing "auto" placeholder into `undefined` so we keep
 * Transformers.js' own default selection logic.
 */
export function normalizeOption(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const str = String(value).trim();
  if (!str || str === "auto") return undefined;
  return str;
}

export type ImageRefLike = {
  uri?: string;
  data?: Uint8Array | string;
  mimeType?: string;
  asset_id?: string | null;
  type?: string;
  width?: number;
  height?: number;
};

export type AudioRefLike = {
  uri?: string;
  data?: Uint8Array | string;
  mimeType?: string;
  asset_id?: string | null;
  type?: string;
};

/**
 * Resolve a media ref to raw bytes through the runtime's canonical resolver,
 * so these nodes accept every ref shape the rest of NodeTool emits: inline
 * `data`, raw-RGBA buffers from an upstream GPU op, `asset://` and
 * `package://` references, a bare `asset_id`, storage URIs, `data:` URIs,
 * absolute paths, and `http(s)` URLs.
 */
export async function loadMediaBytes(
  ref: ImageRefLike | AudioRefLike | undefined,
  context?: ProcessingContext
): Promise<Uint8Array> {
  if (!ref || typeof ref !== "object") return new Uint8Array();
  const bytes = await loadMediaRefBytes(ref, context);
  return bytes ?? new Uint8Array();
}

/** Convert raw image bytes into a Transformers.js RawImage instance. */
export async function bytesToRawImage(
  bytes: Uint8Array,
  mimeType?: string
): Promise<RawImage> {
  if (!bytes.length) {
    throw new Error("Image input is empty");
  }
  const transformers = await loadTransformers();
  if (!transformers.RawImage) {
    throw new Error(
      "Transformers.js does not expose RawImage; cannot decode image input."
    );
  }
  const ab = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(ab).set(bytes);
  const blob = new Blob([ab], { type: mimeType ?? "application/octet-stream" });
  return transformers.RawImage.fromBlob(blob);
}

/** Resolve an image ref into a RawImage suitable for pipelines. */
export async function loadRawImage(
  ref: ImageRefLike | undefined,
  context?: ProcessingContext
): Promise<RawImage> {
  const bytes = await loadMediaBytes(ref, context);
  return bytesToRawImage(bytes, ref?.mimeType);
}

// WAV decoding uses the canonical `parseWavBytes` from
// `@nodetool-ai/audio-nodes` (imported above). It supports 8/16/24/32-bit
// integer PCM, 32-bit IEEE float, and WAVE_FORMAT_EXTENSIBLE, returns
// channel-interleaved Float32 samples, and is pure JS (no native addon /
// subprocess), so it runs on every platform tier. The interleaved result
// is downmixed to mono and resampled by the helpers below for the ASR /
// audio-classification contract (Whisper-style 16 kHz mono Float32).

/** Mix interleaved multi-channel samples down to mono by averaging channels. */
function mixToMono(
  interleaved: Float32Array,
  numChannels: number
): Float32Array {
  if (numChannels <= 1) return interleaved;
  const frames = Math.floor(interleaved.length / numChannels);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < numChannels; c++) {
      sum += interleaved[i * numChannels + c];
    }
    mono[i] = sum / numChannels;
  }
  return mono;
}

/**
 * Decode arbitrary audio bytes (mp3 / m4a / flac / ogg / etc.) to mono float
 * samples at the requested rate, in process.
 */
async function decodeToMonoSamples(
  bytes: Uint8Array,
  targetSampleRate: number
): Promise<Float32Array> {
  const dir = await fs.mkdtemp(joinPath(tmpdir(), "nodetool-tjs-audio-"));
  const inPath = joinPath(dir, "input.bin");
  try {
    await fs.writeFile(inPath, bytes);
    const { samples } = await decodeAudioToPcm(inPath, {
      sampleRate: targetSampleRate,
      channels: 1
    });
    return samples;
  } catch (err) {
    throw new Error(
      `Audio decode failed: ${err instanceof Error ? err.message : String(err)}`
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/**
 * Resolve an audio ref into a mono Float32Array sampled at the requested
 * rate.
 *
 * Transformers.js's own `read_audio()` helper requires the browser
 * `AudioContext` API and does not work in Node, even when passed an
 * ArrayBuffer (it ends up calling `decodeAudioData`). The official guidance
 * is to decode audio externally and feed the pipeline a Float32Array
 * directly:
 *   https://huggingface.co/docs/transformers.js/guides/node-audio-processing
 *
 * Decode strategy:
 *   1. Fast path — if the bytes are already a WAV (PCM 8/16-bit), parse
 *      them in-process. No subprocess overhead.
 *   2. Fallback — for any other format (mp3 / m4a / flac / ogg / etc.)
 *      decode with libav to mono at the target rate. Letting libav do the
 *      resampling gives much better quality than the linear resampler used
 *      for the WAV path.
 */
/**
 * Inspect a RIFF/WAVE `fmt ` chunk when `parseWavBytes` returns null so
 * malformed WAV headers with zero channel count or zero sample rate fail with
 * a clear error instead of falling through to ffmpeg. Valid compressed WAVs
 * (where both fields are positive) still fall through to `decodeToMonoSamples`.
 */
function assertValidRiffWaveFmt(bytes: Uint8Array): void {
  if (bytes.byteLength < 12) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    view.getUint8(0) !== 0x52 ||
    view.getUint8(1) !== 0x49 ||
    view.getUint8(2) !== 0x46 ||
    view.getUint8(3) !== 0x46 ||
    view.getUint8(8) !== 0x57 ||
    view.getUint8(9) !== 0x41 ||
    view.getUint8(10) !== 0x56 ||
    view.getUint8(11) !== 0x45
  ) {
    return;
  }
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkSize = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (
      view.getUint8(offset) === 0x66 && // 'f'
      view.getUint8(offset + 1) === 0x6d && // 'm'
      view.getUint8(offset + 2) === 0x74 && // 't'
      view.getUint8(offset + 3) === 0x20 && // ' '
      chunkSize >= 16 &&
      body + 16 <= bytes.byteLength
    ) {
      const numChannels = view.getUint16(body + 2, true);
      const sampleRate = view.getUint32(body + 4, true);
      if (numChannels <= 0) {
        throw new Error(`Invalid WAV channel count: ${numChannels}`);
      }
      if (sampleRate <= 0) {
        throw new Error(`Invalid WAV sample rate: ${sampleRate}`);
      }
      return;
    }
    offset = body + chunkSize + (chunkSize & 1);
  }
}

export async function decodeAudioBytesToSamples(
  bytes: Uint8Array,
  samplingRate: number
): Promise<Float32Array> {
  if (!bytes.length) {
    throw new Error("Audio input is empty");
  }
  if (!Number.isFinite(samplingRate) || samplingRate <= 0) {
    throw new Error(`Invalid target sample rate: ${samplingRate}`);
  }

  const wav = parseWavBytes(bytes);
  if (!wav) {
    assertValidRiffWaveFmt(bytes);
    return decodeToMonoSamples(bytes, samplingRate);
  }
  if (!Number.isFinite(wav.sampleRate) || wav.sampleRate <= 0) {
    throw new Error(`Invalid WAV sample rate: ${wav.sampleRate}`);
  }
  if (!Number.isInteger(wav.numChannels) || wav.numChannels <= 0) {
    throw new Error(`Invalid WAV channel count: ${wav.numChannels}`);
  }

  const mono = mixToMono(wav.samples, wav.numChannels);
  return resampleLinear(mono, wav.sampleRate, samplingRate);
}

export async function loadAudioSamples(
  ref: AudioRefLike | undefined,
  samplingRate: number,
  context?: ProcessingContext
): Promise<Float32Array> {
  const bytes = await loadMediaBytes(ref, context);
  return decodeAudioBytesToSamples(bytes, samplingRate);
}

export function ensureArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

export function asNumber(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function asString(value: unknown, fallback = ""): string {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

/**
 * Shape of an `hf.*` typed model value as produced by the web Hugging Face
 * model picker. The picker emits an object; legacy graphs may still hold a
 * plain string repo id, so we accept both.
 */
export type HfModelRef = {
  type?: string;
  repo_id?: string;
  path?: string | null;
  variant?: string | null;
  allow_patterns?: string[] | null;
  ignore_patterns?: string[] | null;
};

/**
 * Extract a Hugging Face repo id from a property value. Accepts either the
 * object emitted by the model picker (`{ repo_id, ... }`) or a bare string
 * for backwards compatibility with graphs that predate the picker.
 */
export function extractRepoId(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    const ref = value as HfModelRef;
    if (typeof ref.repo_id === "string") return ref.repo_id;
  }
  return "";
}

/**
 * Build a default value for a `tjs.<task>` typed `model` prop. The web UI
 * uses the `type` discriminator to render the matching model picker.
 */
export function tjsModelDefault(
  type: string,
  repoId: string
): Required<Pick<HfModelRef, "type" | "repo_id">> &
  Pick<HfModelRef, "path" | "variant" | "allow_patterns" | "ignore_patterns"> {
  return {
    type,
    repo_id: repoId,
    path: null,
    variant: null,
    allow_patterns: null,
    ignore_patterns: null
  };
}
