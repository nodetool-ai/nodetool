/**
 * FAL AI Provider — wraps the @fal-ai/client SDK to provide image generation
 * through the standard BaseProvider interface.
 *
 * Supports: textToImage, imageToImage, getAvailableImageModels, and chat
 * against fal's OpenAI-compatible LLM route.
 */

import {
  currentGenerationProviderRequestOptions,
  recordGenerationBindingAsync,
  recordGenerationProviderResult,
  recordGenerationReceiptAsync
} from "../generation-receipt.js";
import {
  BaseProvider,
  type EndpointCallRequest,
  type EndpointCallResult,
  type EndpointProgress,
  type MediaUpload,
  type ProviderCapability
} from "./base-provider.js";
import {
  falGetGeneration,
  falListGenerations,
  type FalGenerationsOptions
} from "./fal-generations.js";
import type {
  ProviderGeneration,
  ProviderGenerationLookup,
  ProviderGenerationPage,
  ProviderGenerationQuery
} from "./provider-generations.js";
import { createLogger } from "@nodetool-ai/config";
import { OpenAICompatProvider } from "./openai-compat-provider.js";
import type {
  ImageModel,
  LanguageModel,
  VideoModel,
  TTSModel,
  MusicModel,
  MusicCoverParams,
  MusicExtendParams,
  MusicInpaintParams,
  MusicSourceParams,
  MusicTask,
  EncodedAudioResult,
  Message,
  ProviderStreamItem,
  TextToImageParams,
  TextToMusicParams,
  AudioToAudioModel,
  AudioToAudioParams,
  ImageToImageParams,
  InpaintingParams,
  TextToVideoParams,
  ImageToVideoParams,
  OutpaintImageParams,
  OutpaintPadding,
  OutpaintVideoParams,
  UpscaleImageParams,
  UpscaleVideoParams,
  MatteVideoParams,
  InterpolateVideoParams,
  RemoveBackgroundParams,
  SegmentImageParams,
  ImageSegmentationMask,
  ImageBox,
  RelightImageParams,
  VectorizeImageParams,
  VideoToVideoParams,
  ExtendVideoParams,
  LipSyncParams,
  SvgLayeringParams,
  SvgLayeringResult,
  VideoToImageParams,
  LayerDecompositionParams,
  DensePerceptionParams,
  DensePerceptionResult
} from "./types.js";
import type {
  ReferenceToVideoInputs,
  ReferenceToVideoParams
} from "./types.js";
import {
  loadImageModels,
  loadManifest,
  loadMusicModels,
  loadAudioToAudioModels,
  loadTTSModels,
  loadVideoModels,
  selectPrimaryImageInput,
  selectEndFrameInput,
  endFrameUnsupportedError,
  sizeEnumToAspect,
  type ModelImageInput
} from "./manifest-models.js";
import {
  validateReferenceInputs,
  getModelReferenceInputs
} from "./manifest-models.js";
import { sniffAudioMime } from "./audio-mime.js";
import { alphaMaskOf, imageSizeOf } from "../image-codec.js";
import { nanoBanana3SegmentParams } from "./nano-banana-3-segment.js";
import {
  FAL_NB3_DENSE_PERCEPTION,
  FAL_NB3_EDIT,
  FAL_NB3_LAYER_DECOMPOSITION,
  FAL_NB3_SEGMENT,
  FAL_NB3_SVG_LAYERING,
  FAL_NB3_TEXT_TO_IMAGE,
  FAL_NB3_UPSAMPLE,
  FAL_NB3_VIDEO_TO_IMAGE,
  falFileUrl,
  falFileUrls,
  falNanoBanana3Models,
  falNb3DensePerceptionInput,
  falNb3EditInput,
  falNb3LayerDecompositionInput,
  falNb3SegmentInput,
  falNb3SvgLayeringInput,
  falNb3TextToImageInput,
  falNb3UpsampleInput,
  falNb3VideoToImageInput,
  requireFalNanoBanana3
} from "./fal-nano-banana-3.js";
import {
  streamedMediaOf,
  type StreamedMediaSlot
} from "../streamed-media.js";
import { resellerVoiceList, vendorVoice } from "./tts-voice.js";
import { probeDurationSec } from "../media/probe.js";
import {
  CONTINUATION_ONLY_ENDPOINTS,
  appendContinuation
} from "./video-continuation.js";
import { snapToGptImage2Size } from "./gpt-image-size.js";
import { detectImageMime } from "./image-mime.js";
import { sniffMediaMime } from "./media-mime.js";
import {
  downloadResultBytes,
  downloadResultMedia
} from "./result-download.js";
import {
  createFalQueueOperations,
  falSubmitAndWait,
  type FalQueueSubmission
} from "./fal-queue.js";
import type { ProviderQueueBinding } from "./provider-queue.js";
import {
  isNonEmptyString,
  isObjectLike,
  isRecord,
  isString
} from "@nodetool-ai/protocol";

const log = createLogger("nodetool.runtime.providers.fal");

/** The host of the fal storage API, which the SDK's upload calls. */
const FAL_REST_ORIGIN = "https://rest.fal.ai";

function combineSignals(
  signal: AbortSignal | undefined,
  timeoutSeconds?: number | null
): AbortSignal | undefined {
  const timeout =
    timeoutSeconds && timeoutSeconds > 0
      ? AbortSignal.timeout(timeoutSeconds * 1000)
      : undefined;
  if (!signal) return timeout;
  if (!timeout) return signal;
  return AbortSignal.any([signal, timeout]);
}

const FAL_MANIFEST_PKG = "@nodetool-ai/fal-nodes";

interface FalMusicEditEndpoint {
  name: string;
  task: Exclude<MusicTask, "text_to_music" | "stem_separation">;
  /**
   * Which request schema the endpoint takes: ACE-Step's `tags`/`lyrics`, or
   * Stable Audio's `prompt` with `mask_start`/`mask_end` (2.5, integers) or
   * `mask_start_seconds`/`mask_end_seconds` (3).
   */
  schema: "ace_step" | "stable_audio_25" | "stable_audio_3";
}

/**
 * Song-editing endpoints and the music task each performs. Field names were
 * read from each endpoint's fal.ai API page on 2026-11-29.
 */
const FAL_MUSIC_EDIT_ENDPOINTS: Record<string, FalMusicEditEndpoint> = {
  "fal-ai/ace-step/audio-to-audio": {
    name: "ACE-Step Remix",
    task: "music_cover",
    schema: "ace_step"
  },
  "fal-ai/ace-step/audio-outpaint": {
    name: "ACE-Step Extend",
    task: "music_extend",
    schema: "ace_step"
  },
  "fal-ai/ace-step/audio-inpaint": {
    name: "ACE-Step Inpaint",
    task: "music_inpaint",
    schema: "ace_step"
  },
  "fal-ai/stable-audio-25/inpaint": {
    name: "Stable Audio 2.5 Inpaint",
    task: "music_inpaint",
    schema: "stable_audio_25"
  },
  "fal-ai/stable-audio-3/medium/audio-inpainting": {
    name: "Stable Audio 3 Medium Inpaint",
    task: "music_inpaint",
    schema: "stable_audio_3"
  }
};
const FAL_MANIFEST_PATH = "fal-manifest.json";

/** fal's OpenAI-compatible chat route (`openrouter/router`). */
const FAL_LLM_BASE_URL = "https://fal.run/openrouter/router/openai/v1";

/** Public, keyless catalog of the ids that route accepts. */
const OPENROUTER_CATALOG_URL = "https://openrouter.ai/api/v1/models";

interface OpenRouterCatalogRow {
  id?: string;
  name?: string;
  supported_parameters?: string[];
}

type FalQueueUpdate = {
  status: string;
  logs?: Array<{ message: string }>;
  queue_position?: number;
};

type FalClient = {
  subscribe(
    endpoint: string,
    opts: {
      input: Record<string, unknown>;
      logs?: boolean;
      onQueueUpdate?: (update: FalQueueUpdate) => void;
      /** Aborts the queued request — see @fal-ai/client RunOptions. */
      abortSignal?: AbortSignal;
    }
  ): Promise<{ data?: Record<string, unknown>; requestId?: string }>;
  storage: {
    upload(file: Blob): Promise<string>;
  };
};

/**
 * fal endpoints differ widely in which params they accept and the shape of
 * inputs (e.g. FLUX-2 edit takes `image_urls: string[]` instead of the usual
 * `image_url: string`; some video endpoints want `video_size` not
 * `image_size`; `aspect_ratio` / `num_frames` / `duration` only exist on a
 * subset). Sending an unknown key or wrong shape returns 422. Drive the args
 * from the shipped manifest rather than guessing.
 */
interface FalManifestField {
  name: string;
  apiParamName?: string;
  propType: string;
  default?: unknown;
  enumValues?: string[];
  acceptsObject?: boolean;
  required?: boolean;
  /** Declared bounds. Numeric for int/float fields, a length for str/list. */
  min?: number;
  max?: number;
}
interface FalManifestEntry {
  endpointId?: string;
  inputFields?: FalManifestField[];
}

let _falManifestByEndpoint: Map<string, FalManifestEntry> | null = null;

function getFalManifestEntry(modelId: string): FalManifestEntry | undefined {
  if (!_falManifestByEndpoint) {
    _falManifestByEndpoint = new Map();
    const data = loadManifest(
      FAL_MANIFEST_PKG,
      FAL_MANIFEST_PATH
    ) as FalManifestEntry[];
    for (const entry of data) {
      if (entry.endpointId) {
        _falManifestByEndpoint.set(entry.endpointId, entry);
      }
    }
  }
  return _falManifestByEndpoint.get(modelId);
}

// ---------------------------------------------------------------------------
// Topaz model variants
// ---------------------------------------------------------------------------

/**
 * fal ships Topaz as one endpoint per media kind and selects the actual Topaz
 * model — Standard V2, Redefine, Wonder 3 for images; Proteus, Artemis, Gaia,
 * Nyx, Starlight for video — through a `model` enum on that endpoint. A single
 * catalog entry per endpoint therefore offers no way to pick one, and every
 * run silently gets fal's default (Standard V2 / Proteus), which is the wrong
 * model for compressed sources, CGI, animation, or generative restoration.
 *
 * So each endpoint is expanded into one catalog entry per variant, id
 * `<endpointId>/<variant>`, and the variant is split back off and sent as
 * `model` when the request is built — the same shape TopazProvider uses for
 * Topaz's own API.
 */
const TOPAZ_UPSCALE_IMAGE = "fal-ai/topaz/upscale/image";
const TOPAZ_UPSCALE_VIDEO = "fal-ai/topaz/upscale/video";
const TOPAZ_VARIANT_ENDPOINTS = [TOPAZ_UPSCALE_IMAGE, TOPAZ_UPSCALE_VIDEO];

/** The `model` enum a Topaz endpoint declares, or [] when it isn't shipped. */
function topazVariants(endpointId: string): string[] {
  const field = getFalManifestEntry(endpointId)?.inputFields?.find(
    (f) => (f.apiParamName ?? f.name) === "model"
  );
  return field?.enumValues ?? [];
}

/**
 * Replace each Topaz entry with one entry per model variant. Entries whose
 * endpoint declares no `model` enum are left as they are, so a manifest that
 * drops the field degrades to today's single entry rather than to none.
 */
function expandTopazVariants<T extends { id: string; name: string }>(
  models: T[]
): T[] {
  const out: T[] = [];
  for (const m of models) {
    const variants = TOPAZ_VARIANT_ENDPOINTS.includes(m.id)
      ? topazVariants(m.id)
      : [];
    if (variants.length === 0) {
      out.push(m);
      continue;
    }
    for (const variant of variants) {
      out.push({
        ...m,
        id: `${m.id}/${variant}`,
        name: `${m.name} — ${variant}`
      });
    }
  }
  return out;
}

/**
 * Split a catalog id back into the fal endpoint and the Topaz `model` value.
 * Bare endpoint ids (saved before variants existed, or typed by hand) resolve
 * to no variant, which leaves fal's own default in place.
 */
function splitTopazVariant(modelId: string): {
  endpointId: string;
  variant?: string;
} {
  for (const endpointId of TOPAZ_VARIANT_ENDPOINTS) {
    const prefix = `${endpointId}/`;
    if (modelId.startsWith(prefix)) {
      return { endpointId, variant: modelId.slice(prefix.length) };
    }
  }
  return { endpointId: modelId };
}

/**
 * BiRefNet's video endpoint is the one fal endpoint that answers `matte_video`:
 * asked for `output_mask`, it returns the grayscale mask beside the cutout.
 * Like Topaz it picks its segmentation model (Light, Heavy, Matting, Portrait,
 * …) through a `model` enum, so it is expanded the same way, one catalog entry
 * per variant, and offered for `matte_video` only. Its plain catalog entry
 * reads as a generic video endpoint, which it is not.
 */
const BIREFNET_VIDEO = "fal-ai/birefnet/v2/video";

function expandMatteVariants(models: VideoModel[]): VideoModel[] {
  const out: VideoModel[] = [];
  for (const m of models) {
    const variants = m.id === BIREFNET_VIDEO ? topazVariants(m.id) : [];
    if (variants.length === 0) {
      out.push(m);
      continue;
    }
    for (const variant of variants) {
      out.push({
        ...m,
        id: `${m.id}/${variant}`,
        name: `BiRefNet — ${variant}`,
        supportedTasks: ["matte_video"]
      });
    }
  }
  return out;
}

/** The mask video URL BiRefNet answers with, as a string or a file object. */
function extractMaskVideoUrl(result: Record<string, unknown>): string {
  const mask = result.mask_video;
  if (isString(mask) && mask !== "") return mask;
  if (isObjectLike(mask) && isString(mask.url) && mask.url !== "") {
    return mask.url;
  }
  throw new Error(
    `The matte endpoint returned no mask video: ${JSON.stringify(result)}`
  );
}

/**
 * `UpscaleImageParams.creativity` is 0–1; the Topaz image endpoint takes a
 * 1–6 level (Redefine only) and rejects anything else, so it is rescaled for
 * that endpoint and passed through untouched everywhere else.
 */
function topazCreativity(
  endpointId: string,
  creativity: number | null | undefined
): number | string | null | undefined {
  if (endpointId !== TOPAZ_UPSCALE_IMAGE || creativity == null) {
    return creativity;
  }
  const level = Math.round(Math.min(1, Math.max(0, creativity)) * 5) + 1;
  return String(level);
}

/** The four per-side outpaint API names, in the order fal declares them. */
const EXPAND_SIDES = [
  ["left", "expand_left"],
  ["right", "expand_right"],
  ["top", "expand_top"],
  ["bottom", "expand_bottom"]
] as const;

/**
 * Write the padding onto whatever `expand_*` fields the endpoint declares.
 *
 * The two families spell the same request differently: image endpoints take
 * pixel counts (`expand_top: 256`), while the wan-vace video ones take a
 * boolean per side plus one shared `expand_ratio`. A pixel count sent to the
 * boolean field is a 422, so the declared type decides — a positive count
 * becomes `true` there, and the ratio rides separately.
 */
function setOutpaintPadding(
  b: FalArgsBuilder,
  padding: OutpaintPadding | null | undefined
): void {
  if (!padding) return;
  for (const [side, apiName] of EXPAND_SIDES) {
    const pixels = padding[side];
    if (pixels == null) continue;
    b.set(apiName, b.propType(apiName) === "bool" ? pixels > 0 : pixels);
  }
}

/**
 * Put the requested voice in an endpoint's `voice`, `speaker` or `voice_id` field. A voice
 * the endpoint does not list fails before the paid request, with the list. A
 * required voice field with no voice requested gets its default or first value.
 */
function setVoiceField(
  b: FalArgsBuilder,
  modelId: string,
  name: string,
  voice: string | undefined
): void {
  const field = b.fieldFor(name);
  if (!field) {
    b.set(name, vendorVoice(modelId, voice));
    return;
  }
  const choices = field.enumValues ?? [];
  if (voice) {
    if (choices.length === 0) {
      // A free-form voice field takes any voice id. ElevenLabs endpoints get
      // the id for a NodeTool voice name or a retired Default voice.
      b.set(name, vendorVoice(modelId, voice));
      return;
    }
    const match = choices.find((c) => c.toLowerCase() === voice.toLowerCase());
    if (!match) {
      throw new Error(
        `${modelId} has no voice "${voice}". Use one of: ${choices.join(", ")}`
      );
    }
    b.set(name, match);
    return;
  }
  if (!field.required) return;
  const fallback =
    typeof field.default === "string" && field.default !== ""
      ? field.default
      : choices[0];
  if (fallback) b.set(name, fallback);
}

/**
 * Helper bound to one endpoint that adds keys only when the manifest declares
 * them, and attaches asset URLs to whatever field name/shape the endpoint
 * actually expects. Falls back to permissive behavior when the endpoint isn't
 * in the manifest, so unknown models keep working as before.
 */
class FalArgsBuilder {
  readonly args: Record<string, unknown> = {};
  private readonly modelId: string;
  private readonly fields: FalManifestField[];
  private readonly accepted: Map<string, FalManifestField>;
  private readonly known: boolean;

  constructor(modelId: string) {
    this.modelId = modelId;
    const entry = getFalManifestEntry(modelId);
    this.known = entry != null;
    this.fields = entry?.inputFields ?? [];
    this.accepted = new Map(
      this.fields.map((f) => [f.apiParamName ?? f.name, f])
    );
  }

  /** True when the endpoint declares `apiName` (or always-true for unknown endpoints). */
  has(apiName: string): boolean {
    return this.known ? this.accepted.has(apiName) : true;
  }

  /** True only when the manifest describes this endpoint and lists `apiName`. */
  declares(apiName: string): boolean {
    return this.known && this.accepted.has(apiName);
  }

  /** Required fields the endpoint declares that the args do not set. */
  missingRequired(): string[] {
    return this.fields
      .filter((f) => f.required && !((f.apiParamName ?? f.name) in this.args))
      .map((f) => f.apiParamName ?? f.name);
  }

  /** The manifest field for `apiName`, when the endpoint declares it. */
  fieldFor(apiName: string): FalManifestField | undefined {
    return this.accepted.get(apiName);
  }

  /** propType for a manifest field by API name, lowercased. */
  propType(apiName: string): string | undefined {
    return this.accepted.get(apiName)?.propType.toLowerCase();
  }

  /**
   * Set `apiName` to `value` only if the endpoint accepts it (or unknown),
   * coercing to the manifest's declared type. fal returns 422 when a value's
   * type doesn't match the field — notably numeric `duration`/`seed`/
   * `num_frames` sent to fields the endpoint declares as `enum`/`str` (e.g.
   * `duration` enums are `"5"`/`"10"`, not `5`). Enum values that aren't in
   * the field's vocabulary are dropped rather than sent; a match is sent
   * with the declared value's type, so numeric enums stay numbers.
   */
  set(apiName: string, value: unknown): this {
    if (value == null) return this;
    if (isString(value) && value === "") return this;
    if (!this.has(apiName)) return this;
    const t = this.propType(apiName);
    if (t === "enum") {
      const v = this.acceptedEnumValue(apiName, String(value));
      if (v !== undefined) this.args[apiName] = v;
      return this;
    }
    if (t === "str" && !isString(value)) {
      this.args[apiName] = String(value);
      return this;
    }
    if (t === "int" || t === "float") {
      const n = this.numericValue(apiName, value, t === "int");
      if (n !== undefined) this.args[apiName] = n;
      return this;
    }
    this.args[apiName] = value;
    return this;
  }

  /**
   * Coerce a numeric field to what the endpoint declares: integers are
   * rounded, and both kinds are clamped to the field's `min`/`max`. fal
   * returns 422 for a value outside the declared range or a float sent to an
   * `int` field — a 1.5 s storyboard shot sent as `duration` to an endpoint
   * declaring `int` 5..15 fails the whole render. Clamping produces the
   * nearest clip the model can make instead. Non-numeric values are dropped.
   */
  private numericValue(
    apiName: string,
    value: unknown,
    isInt: boolean
  ): number | undefined {
    const raw = isString(value) ? Number(value) : value;
    if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
    const field = this.accepted.get(apiName);
    let n = isInt ? Math.round(raw) : raw;
    if (field) {
      if (typeof field.min === "number" && n < field.min) n = field.min;
      if (typeof field.max === "number" && n > field.max) n = field.max;
      if (isInt) n = Math.round(n);
    }
    return n;
  }

  /** Same as set() but always writes (used for required canonical keys like prompt). */
  force(apiName: string, value: unknown): this {
    if (value != null) this.args[apiName] = value;
    return this;
  }

  /**
   * Write `value` to the first name in `apiNames` the endpoint declares. Used
   * where one concept has many spellings across endpoints (a segmentation text
   * prompt is `prompt`, `text_prompt`, `text_input` or `object`), so writing a
   * single name would drop the value on every endpoint using another.
   */
  setFirst(apiNames: readonly string[], value: unknown): this {
    for (const apiName of apiNames) {
      if (this.has(apiName)) {
        return this.set(apiName, value);
      }
    }
    // The endpoint declares none of them — an unknown key would 422 the call,
    // and the model simply does not take this prompt kind.
    return this;
  }

  /**
   * Write `value` to the first name in `apiNames` the endpoint declares, even
   * when {@link set} would drop it. An empty string is a meaningful value on a
   * segmentation prompt field: fal fills an absent field with the endpoint's
   * own default, and sam-3.1 defaults `prompt` to `"wheel"`.
   */
  forceFirst(apiNames: readonly string[], value: unknown): this {
    for (const apiName of apiNames) {
      if (this.has(apiName)) {
        return this.force(apiName, value);
      }
    }
    return this;
  }

  /**
   * The `kind`-typed asset inputs the endpoint declares, as {@link
   * ModelImageInput}s (apiName / isList / name), in manifest order.
   */
  private assetInputs(kind: "image" | "video" | "audio"): ModelImageInput[] {
    return this.fields
      .filter((f) => {
        const t = f.propType.toLowerCase();
        return t === kind || t === `list[${kind}]`;
      })
      .map((f) => ({
        apiName: f.apiParamName ?? f.name,
        isList: f.propType.toLowerCase().startsWith("list["),
        name: f.name
      }));
  }

  /**
   * Pick the field a source asset should attach to. For images this is the
   * primary source field, skipping auxiliary slots (mask/control/reference/
   * style/pose/end-frame, …) that must never receive the source image — the
   * same {@link selectPrimaryImageInput} the model picker uses. For video/audio
   * (endpoints with a single such field) it's the first declared field.
   */
  private selectAssetField(
    kind: "image" | "video" | "audio",
    count: number
  ): ModelImageInput | undefined {
    const inputs = this.assetInputs(kind);
    if (inputs.length === 0) return undefined;
    if (kind === "image") return selectPrimaryImageInput(inputs, count);
    return inputs[0];
  }

  /**
   * Attach an uploaded asset URL to whatever field (image/video/audio) the
   * endpoint declares. Handles list-typed fields (`list[image]` -> array).
   * If the endpoint isn't in the manifest, falls back to `${kind}_url`.
   */
  attachAsset(
    kind: "image" | "video" | "audio",
    url: string,
    fallbackApiName?: string
  ): this {
    const field = this.selectAssetField(kind, 1);
    if (field) {
      this.args[field.apiName] = field.isList ? [url] : url;
    } else {
      this.args[fallbackApiName ?? `${kind}_url`] = url;
    }
    return this;
  }

  /**
   * Attach one or more uploaded asset URLs to whatever field (image/video/
   * audio) the endpoint declares. When the endpoint declares a list-typed field
   * (e.g. `image_urls`), every URL is sent; otherwise only the first URL is
   * attached to the single-valued field. Auxiliary image slots (mask, control,
   * reference/style/end-frame, …) are skipped so the source never lands there.
   * Falls back to `${kind}_url` (first URL) for endpoints not in the manifest.
   */
  attachAssets(
    kind: "image" | "video" | "audio",
    urls: string[],
    fallbackApiName?: string
  ): this {
    if (urls.length === 0) return this;
    const field = this.selectAssetField(kind, urls.length);
    if (field) {
      this.args[field.apiName] = field.isList ? urls : urls[0];
    } else {
      this.args[fallbackApiName ?? `${kind}_url`] = urls[0];
    }
    return this;
  }

  /**
   * The field the endpoint declares for the last frame of an image-to-video
   * clip, whatever its declared type. Throws when the endpoint declares none
   * or is not in the manifest, so an end frame is never dropped without a
   * word.
   */
  endFrameField(): ModelImageInput {
    const field = selectEndFrameInput(
      this.fields.map((f) => ({
        apiName: f.apiParamName ?? f.name,
        name: f.name,
        isList: f.propType.toLowerCase().startsWith("list[")
      }))
    );
    if (!field) throw endFrameUnsupportedError("FAL", this.modelId);
    return field;
  }

  referenceAssetInputs(kind: "image" | "video"): ModelImageInput[] {
    return getModelReferenceInputs(
      FAL_MANIFEST_PKG,
      FAL_MANIFEST_PATH,
      this.modelId
    )
      .filter((field) => field.kind === kind)
      .map(({ kind: _kind, ...field }) => field);
  }

  attachReferenceAssets(kind: "image" | "video", urls: string[]): this {
    if (urls.length === 0) return this;
    const fields = this.referenceAssetInputs(kind);
    const field = fields[0];
    if (!field) return this;
    this.args[field.apiName] = field.isList ? urls : urls[0];
    return this;
  }

  /**
   * Attach an inpaint mask URL to whatever mask field the endpoint declares.
   * Endpoints name it `mask_url`, `mask_image_url`, `static_mask_url`, etc. —
   * all `image`-typed fields whose name contains "mask". Falls back to
   * `mask_url` for endpoints not in the manifest.
   */
  attachMask(url: string): this {
    const field = this.fields.find((f) => {
      const t = f.propType.toLowerCase();
      const apiName = (f.apiParamName ?? f.name).toLowerCase();
      return (t === "image" || t === "list[image]") && apiName.includes("mask");
    });
    if (field) {
      const apiName = field.apiParamName ?? field.name;
      this.args[apiName] = field.propType.toLowerCase().startsWith("list[")
        ? [url]
        : url;
    } else {
      this.args.mask_url = url;
    }
    return this;
  }

  /**
   * Set `image_size`. fal endpoints typically declare it as an enum string
   * ("square_hd", ...) — passing `{width, height}` to those returns 422. Only
   * write the dict shape when the manifest field exists and isn't enum.
   */
  setImageSize(width?: number | null, height?: number | null): this {
    if (!width || !height) return this;
    if (this.modelId.startsWith("openai/gpt-image-2.5/")) {
      const size = snapToGptImage2Size(width, height);
      if (size && this.field("image_size")?.acceptsObject) {
        this.args.image_size = { width: size[0], height: size[1] };
      }
      return this;
    }
    const t = this.propType("image_size");
    if (!this.known) {
      this.args.image_size = { width, height };
    } else if (t && (t !== "enum" || this.field("image_size")?.acceptsObject)) {
      this.args.image_size = { width, height };
    }
    return this;
  }

  /**
   * Validate `value` against a manifest field's enum. Returns the value if
   * accepted, otherwise undefined (so we drop it rather than 422 the request).
   * Returns the value as-is when the endpoint isn't in the manifest or the
   * field isn't an enum, so we don't block unknown endpoints.
   */
  private acceptedEnumValue(
    apiName: string,
    value: string | null | undefined
  ): string | number | undefined {
    if (!value) return undefined;
    if (!this.known) return value;
    const field = this.accepted.get(apiName);
    if (!field) return undefined;
    if (field.propType.toLowerCase() !== "enum") return value;
    const enumValues = field.enumValues;
    if (!enumValues || enumValues.length === 0) return value;
    // Some endpoints declare numeric vocabularies (`duration: [6, 8, 10]`).
    // Match on the string form and send the declared value with its type.
    return (enumValues as Array<string | number>).find(
      (accepted) => String(accepted) === value
    );
  }

  private field(apiName: string): FalManifestField | undefined {
    return this.accepted.get(apiName);
  }

  /** Declared enum vocabulary for an enum-typed field, or undefined. */
  private enumValuesOf(apiName: string): string[] | undefined {
    const field = this.accepted.get(apiName);
    if (!field || field.propType.toLowerCase() !== "enum") return undefined;
    return field.enumValues;
  }

  /**
   * Route an aspect ratio + resolution pair to whichever of the endpoint's
   * size-shaping enum fields it actually declares: `aspect_ratio`,
   * `resolution`, `video_size`, `image_size`. Values that don't match the
   * field's enum are dropped rather than sent (fal returns 422 for those).
   *
   *   aspectRatio: "1:1" | "16:9" | "9:16" | "4:3" | "3:4" | "21:9" | ...
   *   resolution:  "720p" | "1080p" | "1K" | ...
   */
  setSize(aspectRatio?: string | null, resolution?: string | null): this {
    const ar = this.acceptedEnumValue("aspect_ratio", aspectRatio);
    if (ar) this.args.aspect_ratio = ar;

    const res = this.acceptedEnumValue("resolution", resolution);
    if (res) this.args.resolution = res;

    // `video_size` / `image_size` are enums whose vocabulary varies per endpoint
    // (square_hd, landscape_16_9, landscape_3_2, 1536x1024, ...). Pick the value
    // the endpoint ITSELF declares whose ratio matches `aspectRatio`, using the
    // same size→aspect map the model picker derives its options from — so any
    // ratio the picker offers round-trips to a value fal accepts. Unknown
    // endpoints (no declared enum) fall back to the canonical short list.
    for (const apiName of ["video_size", "image_size"] as const) {
      // Only set if not already set (e.g. setImageSize() may have written
      // image_size as a dict for endpoints that accept that shape).
      if (apiName in this.args) continue;
      const declared = this.enumValuesOf(apiName);
      const sized = declared
        ? pickSizeEnumForAspect(declared, aspectRatio)
        : aspectRatioToSizeEnum(aspectRatio);
      const v = this.acceptedEnumValue(apiName, sized);
      if (v) this.args[apiName] = v;
    }
    return this;
  }
}

/**
 * Map common aspect ratios to fal's image_size / video_size enum vocabulary.
 * Returns undefined for ratios fal doesn't have a native enum for; the caller
 * will then drop the field rather than risk a 422.
 */
function aspectRatioToSizeEnum(
  aspectRatio?: string | null
): string | undefined {
  if (!aspectRatio) return undefined;
  switch (aspectRatio) {
    case "1:1":
      return "square_hd";
    case "16:9":
      return "landscape_16_9";
    case "9:16":
      return "portrait_16_9";
    case "4:3":
      return "landscape_4_3";
    case "3:4":
      return "portrait_4_3";
    case "auto":
      return "auto";
    default:
      return undefined;
  }
}

/**
 * Given the size-enum values an endpoint declares, pick the one whose aspect
 * ratio matches `aspectRatio` (via {@link sizeEnumToAspect} — the same map the
 * model picker uses to build its option list, so extraction and request-shaping
 * agree). When several declared values share the ratio (e.g. `square` and
 * `square_hd`), prefer the higher-resolution variant. Returns undefined when
 * the endpoint declares no value for that ratio.
 */
function pickSizeEnumForAspect(
  declared: string[],
  aspectRatio?: string | null
): string | undefined {
  if (!aspectRatio) return undefined;
  const matches = declared.filter((v) => sizeEnumToAspect(v) === aspectRatio);
  if (matches.length === 0) return undefined;
  return matches.sort((a, b) => sizeEnumRank(b) - sizeEnumRank(a))[0];
}

/** Rough quality ordering so "square_hd" beats "square", "…_uhd" beats both. */
function sizeEnumRank(value: string): number {
  const v = value.toLowerCase();
  if (v.includes("uhd")) return 3;
  if (v.includes("hd")) return 2;
  const dims = v.match(/(\d+)x(\d+)/);
  if (dims) return 1 + (Number(dims[1]) * Number(dims[2])) / 1e9;
  return 1;
}

export class FalProvider extends BaseProvider {
  private apiKey: string;
  private _client: FalClient | null = null;
  private _chat: OpenAICompatProvider | null = null;
  private readonly _fetch: typeof fetch;
  private readonly _webhookUrl: string | undefined;
  private readonly _origin: string | undefined;
  private readonly _onQueueAccepted:
    | ((submission: FalQueueSubmission) => void | Promise<void>)
    | undefined;
  private readonly _onQueueBound:
    | ((binding: ProviderQueueBinding) => void | Promise<void>)
    | undefined;
  /** Model ids the catalog says accept `tools`. Filled by the model listing. */
  private _toolCapableModels: Set<string> | null = null;

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return [
      "text_to_image",
      "image_to_image",
      "text_to_video",
      "image_to_video",
      "reference_to_video",
      "inpainting",
      "outpaint_image",
      "upscale_image",
      "remove_background",
      "relight_image",
      "segment_image",
      "vectorize_image",
      "svg_layering",
      "video_to_image",
      "layer_decomposition",
      "dense_perception",
      "video_to_video",
      "extend_video",
      "upscale_video",
      "interpolate_video",
      "outpaint_video",
      "matte_video",
      "lip_sync",
      "text_to_speech",
      "text_to_music",
      "music_cover",
      "music_extend",
      "music_inpaint",
      "audio_to_audio",
      "list_generations",
      "get_generation"
    ];
  }

  static override requiredSecrets(): string[] {
    return ["FAL_API_KEY"];
  }

  constructor(
    secrets: Record<string, unknown> = {},
    options: {
      fetchFn?: typeof fetch;
      webhookUrl?: string;
      /**
       * A loopback fal for tests: the queue calls and the storage upload go
       * to this origin in place of queue.fal.run and rest.fal.ai, and a
       * result file on this origin is read without the public host check.
       * Unset in production.
       */
      origin?: string;
      onQueueAccepted?: (
        submission: FalQueueSubmission
      ) => void | Promise<void>;
      onQueueBound?: (binding: ProviderQueueBinding) => void | Promise<void>;
    } = {}
  ) {
    super("fal_ai");
    this.apiKey = (secrets["FAL_API_KEY"] as string) ?? "";
    this._fetch = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this._webhookUrl = options.webhookUrl;
    this._origin = options.origin;
    this._onQueueAccepted = options.onQueueAccepted;
    this._onQueueBound = options.onQueueBound;
  }

  /**
   * Download one result file, as {@link downloadBytes} does. With a test
   * origin, a file on that origin is read by plain fetch: the checked fetch
   * refuses a loopback address.
   */
  private downloadResult(
    url: string,
    signal?: AbortSignal,
    slot?: StreamedMediaSlot
  ): Promise<Uint8Array> {
    const origin = this._origin;
    const onOrigin = origin !== undefined && URL.canParse(url) && new URL(url).origin === origin;
    return downloadBytes(url, signal, slot, onOrigin ? this._fetch : undefined);
  }

  /** Build an onQueueUpdate callback that forwards progress via emitMessage. */
  private makeQueueUpdateHandler(): (update: FalQueueUpdate) => void {
    let tick = 0;
    return (update) => {
      if (update.status === "IN_PROGRESS") {
        tick++;
        const logs = update.logs ?? [];
        // Emit one message per log line; if no logs, emit a heartbeat tick
        if (logs.length > 0) {
          for (const entry of logs) {
            this.emitMessage({
              type: "node_progress",
              node_id: "",
              progress: tick,
              total: 0,
              chunk: entry.message
            });
          }
        } else {
          this.emitMessage({
            type: "node_progress",
            node_id: "",
            progress: tick,
            total: 0,
            chunk: ""
          });
        }
      }
    };
  }

  private async getClient(): Promise<FalClient> {
    if (this._client) return this._client;
    const falMod = await import("@fal-ai/client");
    // In esbuild ESM code-splitting, dynamically importing a CommonJS package
    // exposes its exports on `.default` rather than as top-level named exports.
    const createFalClient =
      falMod.createFalClient ??
      (falMod as unknown as { default?: { createFalClient?: typeof falMod.createFalClient } }).default
        ?.createFalClient;
    if (typeof createFalClient !== "function") {
      throw new Error("Failed to resolve createFalClient from @fal-ai/client");
    }
    const origin = this._origin;
    const client = createFalClient({
      credentials: this.apiKey,
      ...(origin && {
        requestMiddleware: async (request) => {
          let rewritten = request.url;
          try {
            const parsed = new URL(request.url);
            if (parsed.origin === FAL_REST_ORIGIN) {
              rewritten = `${origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
            }
          } catch {
            // Keep the original URL when it cannot be parsed.
          }
          return { ...request, url: rewritten };
        }
      })
    });
    // The SDK's subscribe() hides submit/bind/wait and enables automatic POST
    // retries. Use the explicit adapter when this is a queue-capable SDK. The
    // fallback keeps injected legacy clients and older hosts compatible.
    const queueCapable =
      typeof client === "object" &&
      client !== null &&
      "queue" in client &&
      typeof client.queue === "object" &&
      client.queue !== null;
    this._client = {
      subscribe: async (endpoint, opts) => {
        if (!queueCapable) {
          const result = await client.subscribe(endpoint, opts);
          recordGenerationProviderResult(result.data ?? result);
          return result;
        }
        const operations = createFalQueueOperations({
          apiKey: this.apiKey,
          fetchFn: this._fetch,
          ...(origin && { origin })
        });
        const request: {
          endpoint: string;
          input: Record<string, unknown>;
          signal?: AbortSignal;
          webhookUrl?: string;
        } = {
          endpoint,
          input: opts.input
        };
        const providerRequestOptions =
          currentGenerationProviderRequestOptions();
        if (opts.abortSignal) request.signal = opts.abortSignal;
        const webhookUrl =
          this._webhookUrl ?? providerRequestOptions?.webhookUrl;
        if (webhookUrl) request.webhookUrl = webhookUrl;
        const result = await falSubmitAndWait(operations, request, {
          signal: opts.abortSignal,
          onAccepted: (submission) => {
            // The id is recorded immediately after the non-retried POST and
            // before any status/result wait, so a later wait timeout preserves
            // the provider identity for a host lifecycle adapter.
            return (async () => {
              await recordGenerationReceiptAsync(
                { provider_request_id: submission.providerRequestId },
                submission
              );
              await this._onQueueAccepted?.(submission);
            })();
          },
          onBound: async (binding) => {
            await recordGenerationBindingAsync(binding);
            await this._onQueueBound?.(binding);
          },
          onUpdate: (observation) => {
            const status =
              typeof observation.rawStatus === "object" &&
              observation.rawStatus !== null &&
              "status" in observation.rawStatus &&
              typeof observation.rawStatus.status === "string"
                ? observation.rawStatus.status
                : observation.state === "queued"
                  ? "IN_QUEUE"
                  : observation.state === "running"
                    ? "IN_PROGRESS"
                    : "COMPLETED";
            const logs =
              typeof observation.rawStatus === "object" &&
              observation.rawStatus !== null &&
              "logs" in observation.rawStatus &&
              Array.isArray(observation.rawStatus.logs)
                ? observation.rawStatus.logs
                : undefined;
            const queuePosition =
              typeof observation.rawStatus === "object" &&
              observation.rawStatus !== null &&
              "queue_position" in observation.rawStatus &&
              typeof observation.rawStatus.queue_position === "number"
                ? observation.rawStatus.queue_position
                : undefined;
            const update: FalQueueUpdate = {
              status,
              logs: logs?.filter(
                (entry): entry is { message: string } =>
                  typeof entry === "object" &&
                  entry !== null &&
                  "message" in entry &&
                  typeof entry.message === "string"
              )
            };
            if (queuePosition !== undefined) {
              update.queue_position = queuePosition;
            }
            opts.onQueueUpdate?.(update);
          }
        });
        recordGenerationProviderResult(result.data);
        return { data: result.data, requestId: result.requestId };
      },
      storage: client.storage
    };
    return this._client;
  }

  override supportsEndpointCalls(): boolean {
    return true;
  }

  /**
   * Run one FAL endpoint with the caller's input, unchanged, through the
   * queue. The output is the endpoint's JSON. Queue positions and log lines
   * reach `onProgress`. FAL has one endpoint family, so a `route` is refused.
   */
  override async callEndpoint(
    req: EndpointCallRequest
  ): Promise<EndpointCallResult> {
    if (req.route !== undefined) {
      throw new Error(`fal_ai does not accept an endpoint route: ${req.route}`);
    }
    this.requireApiKey();
    const client = await this.getClient();
    const options: Parameters<FalClient["subscribe"]>[1] = {
      input: req.input,
      logs: true
    };
    const onProgress = req.onProgress;
    if (onProgress) {
      options.onQueueUpdate = (update) => forwardQueueUpdate(update, onProgress);
    }
    if (req.signal) options.abortSignal = req.signal;
    const result = await client.subscribe(req.model, options);
    return {
      output: result.data ?? result,
      requestId: result.requestId ?? null
    };
  }

  /** Upload bytes to FAL storage and return the hosted URL. */
  override async uploadMedia(upload: MediaUpload): Promise<string> {
    this.requireApiKey();
    upload.signal?.throwIfAborted();
    return this.upload(upload.bytes, upload.mimeType);
  }

  /** The endpoint path fails here instead of sending an unauthenticated call. */
  private requireApiKey(): void {
    if (!this.apiKey) throw new Error("FAL_API_KEY is not configured");
  }

  /** How the platform-API client reaches FAL: this provider's fetch, its signal. */
  private generationsOptions(
    signal: AbortSignal | undefined
  ): FalGenerationsOptions {
    const options: FalGenerationsOptions = { fetchFn: this._fetch };
    if (signal) options.signal = signal;
    return options;
  }

  /**
   * FAL's own record of this account's requests, through its Platform APIs —
   * generations this installation never ran included, at the cost FAL billed.
   * See `fal-generations.ts` for which endpoint answers what.
   */
  override async listGenerations(
    query: ProviderGenerationQuery = {}
  ): Promise<ProviderGenerationPage> {
    return falListGenerations(
      this.apiKey,
      query,
      this.generationsOptions(query.signal)
    );
  }

  /** One FAL request by its request id — the id the local row keeps. */
  override async getGeneration(
    requestId: string,
    options: ProviderGenerationLookup = {}
  ): Promise<ProviderGeneration | null> {
    return falGetGeneration(
      this.apiKey,
      requestId,
      options,
      this.generationsOptions(options.signal)
    );
  }

  /**
   * The manifest's image endpoints. Nano Banana 3 comes from its own list,
   * which declares tasks such as `svg_layering` that the manifest can't infer.
   */
  override async getAvailableImageModels(): Promise<ImageModel[]> {
    const nanoBanana3 = falNanoBanana3Models();
    const ownList = new Set(nanoBanana3.map((m) => m.id));
    const manifest = expandTopazVariants(
      loadImageModels(FAL_MANIFEST_PKG, FAL_MANIFEST_PATH, "fal_ai")
    ).filter((m) => !ownList.has(m.id));
    return [...manifest, ...nanoBanana3];
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return expandMatteVariants(
      expandTopazVariants(
        loadVideoModels(FAL_MANIFEST_PKG, FAL_MANIFEST_PATH, "fal_ai")
      )
    );
  }

  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    return loadTTSModels(FAL_MANIFEST_PKG, FAL_MANIFEST_PATH, "fal_ai").map(
      (model) => {
        const voices = resellerVoiceList(model.id, model.voices);
        return voices ? { ...model, voices } : model;
      }
    );
  }

  /**
   * The manifest's music endpoints, plus the song-editing endpoints listed in
   * {@link FAL_MUSIC_EDIT_ENDPOINTS} under the task each one performs.
   */
  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    const generators = loadMusicModels(
      FAL_MANIFEST_PKG,
      FAL_MANIFEST_PATH,
      "fal_ai"
    ).filter((m) => !(m.id in FAL_MUSIC_EDIT_ENDPOINTS));
    const editors: MusicModel[] = Object.entries(FAL_MUSIC_EDIT_ENDPOINTS).map(
      ([id, endpoint]) => ({
        id,
        name: endpoint.name,
        provider: "fal_ai",
        supportedTasks: [endpoint.task]
      })
    );
    return [...generators, ...editors];
  }

  /** The edit endpoint for `modelId`, or an error naming the ones that fit. */
  private musicEditEndpoint(modelId: string, task: MusicTask): FalMusicEditEndpoint {
    const endpoint = FAL_MUSIC_EDIT_ENDPOINTS[modelId];
    if (!endpoint || endpoint.task !== task) {
      const fits = Object.entries(FAL_MUSIC_EDIT_ENDPOINTS)
        .filter(([, e]) => e.task === task)
        .map(([id]) => id);
      throw new Error(
        `fal model ${modelId} does not support ${task}. Use one of: ${fits.join(", ")}`
      );
    }
    return endpoint;
  }

  /** Upload the source, run one edit endpoint and download its audio. */
  private async runMusicEdit(
    modelId: string,
    source: Uint8Array,
    params: MusicSourceParams,
    fields: Record<string, unknown>
  ): Promise<EncodedAudioResult> {
    if (source.byteLength === 0) throw new Error("source audio is empty");
    const signal = combineSignals(params.signal, params.timeoutSeconds);
    signal?.throwIfAborted();
    const url = await this.upload(
      source,
      params.sourceMimeType || sniffAudioMime(source)
    );
    signal?.throwIfAborted();
    // The edit endpoints' schemas are known (FAL_MUSIC_EDIT_ENDPOINTS), so
    // the body is written directly: unset fields are left out.
    const input: Record<string, unknown> = { audio_url: url };
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined && value !== null && value !== "") input[key] = value;
    }
    if (params.seed != null && params.seed >= 0) input.seed = Math.trunc(params.seed);
    this.recordRequestPayload(input);
    log.debug("FAL music edit", { model: modelId });
    const client = await this.getClient();
    const result = await client.subscribe(modelId, {
      input,
      logs: true,
      onQueueUpdate: this.makeQueueUpdateHandler(),
      abortSignal: signal
    });
    const data = (result.data ?? result) as Record<string, unknown>;
    const bytes = await this.downloadResult(extractAudioUrl(data), signal);
    return { data: bytes, mimeType: resultAudioMime(bytes) };
  }

  /**
   * ACE-Step remix (`fal-ai/ace-step/audio-to-audio`). The endpoint edits from
   * the source's tags and lyrics to the target ones; without source tags the
   * target style stands in for them.
   */
  override async musicCover(
    source: Uint8Array,
    params: MusicCoverParams
  ): Promise<EncodedAudioResult> {
    const modelId = params.model.id;
    this.musicEditEndpoint(modelId, "music_cover");
    const tags = params.prompt?.trim();
    if (!tags) throw new Error("A cover needs a target style prompt");
    return this.runMusicEdit(modelId, source, params, {
      edit_mode: "remix",
      tags,
      original_tags: params.sourcePrompt?.trim() || tags,
      lyrics: params.lyrics,
      original_lyrics: params.sourceLyrics
    });
  }

  /** ACE-Step outpaint (`fal-ai/ace-step/audio-outpaint`). */
  override async musicExtend(
    source: Uint8Array,
    params: MusicExtendParams
  ): Promise<EncodedAudioResult> {
    const modelId = params.model.id;
    this.musicEditEndpoint(modelId, "music_extend");
    if (params.continueAtSeconds != null) {
      throw new Error(`fal ${modelId} extends from the ends only; continueAtSeconds is not supported`);
    }
    const tags = params.prompt?.trim();
    if (!tags) throw new Error("Extending needs a style prompt");
    return this.runMusicEdit(modelId, source, params, {
      tags,
      lyrics: params.lyrics,
      extend_before_duration: params.extendBeforeSeconds,
      extend_after_duration: params.extendAfterSeconds
    });
  }

  /**
   * Regenerate a window: ACE-Step (`start_time`/`end_time`) or Stable Audio
   * (`mask_start`/`mask_end` on 2.5, `mask_*_seconds` on 3). Only `replace`.
   */
  override async musicInpaint(
    source: Uint8Array,
    params: MusicInpaintParams
  ): Promise<EncodedAudioResult> {
    const modelId = params.model.id;
    const endpoint = this.musicEditEndpoint(modelId, "music_inpaint");
    const mode = params.mode ?? "replace";
    if (mode !== "replace") {
      throw new Error(`fal ${modelId} supports inpaint mode "replace" only, not "${mode}"`);
    }
    const prompt = params.prompt?.trim();
    if (!prompt) throw new Error("Inpainting needs a style prompt");
    const start = params.startSeconds ?? 0;
    const end =
      params.endSeconds ??
      (await probeDurationSec(source, { signal: params.signal }));
    if (end == null || !(end > start)) {
      throw new Error("Inpainting needs an end time after the start time");
    }
    const fields: Record<string, unknown> =
      endpoint.schema === "ace_step"
        ? { tags: prompt, lyrics: params.lyrics, start_time: start, end_time: end }
        : endpoint.schema === "stable_audio_25"
          ? { prompt, mask_start: Math.floor(start), mask_end: Math.ceil(end) }
          : { prompt, mask_start_seconds: start, mask_end_seconds: end };
    return this.runMusicEdit(modelId, source, params, fields);
  }

  override async getAvailableAudioToAudioModels(): Promise<
    AudioToAudioModel[]
  > {
    return loadAudioToAudioModels(
      FAL_MANIFEST_PKG,
      FAL_MANIFEST_PATH,
      "fal_ai"
    );
  }

  /**
   * Rewrite a recording. The source audio is uploaded and attached to whatever
   * audio field the endpoint declares; the optional direction fields are only
   * written where the manifest declares them, so a voice changer that takes a
   * `voice` and a separator that takes nothing both work off one call.
   */
  override async audioToAudio(
    audio: Uint8Array,
    params: AudioToAudioParams
  ): Promise<EncodedAudioResult> {
    const modelId = params.model.id;
    const signal = combineSignals(params.signal, params.timeoutSeconds);
    signal?.throwIfAborted();
    const url = await this.upload(audio, "audio/mpeg");
    signal?.throwIfAborted();
    const b = new FalArgsBuilder(modelId);
    b.attachAsset("audio", url)
      .set("prompt", params.prompt)
      .set("voice", params.voice)
      .set("strength", params.strength);
    if (params.seed != null && params.seed !== -1) b.set("seed", params.seed);
    this.recordRequestPayload(b.args);
    log.debug("FAL audioToAudio", { model: modelId });
    const client = await this.getClient();
    const result = await client.subscribe(modelId, {
      input: b.args,
      logs: true,
      onQueueUpdate: this.makeQueueUpdateHandler(),
      abortSignal: signal
    });
    const data = (result.data ?? result) as Record<string, unknown>;
    const bytes = await this.downloadResult(extractAudioUrl(data), signal);
    return { data: bytes, mimeType: resultAudioMime(bytes) };
  }

  /**
   * Generate music as an encoded audio file. FAL music endpoints (Stable Audio,
   * MiniMax Music, ACE-Step, DiffRhythm, …) return a file URL, so this mirrors
   * {@link textToSpeechEncoded}: shape the request from the manifest, run it,
   * and download the resulting audio bytes.
   */
  override async textToMusic(
    params: TextToMusicParams
  ): Promise<EncodedAudioResult> {
    if (!params.prompt) throw new Error("prompt must not be empty");
    const client = await this.getClient();
    const modelId = params.model.id;
    const input = this.buildTextToMusicArgs(modelId, params);
    this.recordRequestPayload(input);
    log.debug("FAL textToMusic", { model: modelId });
    const result = await client.subscribe(modelId, {
      input,
      logs: true,
      abortSignal: params.signal,
      onQueueUpdate: this.makeQueueUpdateHandler()
    });
    const data = (result.data ?? result) as Record<string, unknown>;
    const bytes = await this.downloadResult(extractAudioUrl(data), params.signal);
    return { data: bytes, mimeType: resultAudioMime(bytes) };
  }

  /**
   * Shape music inputs for whatever the endpoint declares. The text prompt
   * lands in `prompt`; lyrics (for vocal models) and duration land in whichever
   * of the heterogeneous duration/lyrics fields the endpoint accepts.
   * {@link FalArgsBuilder.set} drops keys the endpoint doesn't declare.
   */
  private buildTextToMusicArgs(
    modelId: string,
    params: TextToMusicParams
  ): Record<string, unknown> {
    const b = new FalArgsBuilder(modelId);
    b.force("prompt", params.prompt)
      .set("style_prompt", params.prompt)
      .set("lyrics", params.lyrics)
      .set("lyrics_prompt", params.lyrics);
    if (params.durationSeconds != null) {
      b.set("duration", params.durationSeconds)
        .set("seconds_total", params.durationSeconds)
        .set("music_duration", params.durationSeconds);
      if (b.declares("music_length_ms")) {
        // ElevenLabs expects an integer, despite the optional field's string
        // type in the generated manifest: https://fal.ai/models/fal-ai/elevenlabs/music/api
        b.force("music_length_ms", Math.round(params.durationSeconds * 1000));
      }
    }
    if (params.seed != null && params.seed !== -1) b.set("seed", params.seed);
    return b.args;
  }

  /**
   * Generate speech as an encoded audio file (mp3/wav, depending on the
   * endpoint). FAL TTS endpoints return a file URL rather than raw PCM, so the
   * unified TTS node consumes this encoded path instead of streaming samples.
   */
  override async textToSpeechEncoded(args: {
    text: string;
    model: string;
    voice?: string;
    speed?: number;
    language?: string;
    instructions?: string;
    audioFormat?: string;
  }): Promise<EncodedAudioResult | null> {
    if (!args.text) throw new Error("text must not be empty");
    const client = await this.getClient();
    const input = this.buildTextToSpeechArgs(args.model, args);
    log.debug("FAL textToSpeech", { model: args.model });
    const result = await client.subscribe(args.model, {
      input,
      logs: true,
      onQueueUpdate: this.makeQueueUpdateHandler()
    });
    const data = (result.data ?? result) as Record<string, unknown>;
    const bytes = await this.downloadResult(extractAudioUrl(data));
    return { data: bytes, mimeType: resultAudioMime(bytes) };
  }

  /**
   * Shape TTS inputs for whatever the endpoint declares. The spoken text lands
   * in the first text-like field the endpoint accepts; the voice lands in
   * `voice` / `speaker` when enumerated. {@link FalArgsBuilder.set} drops keys
   * the endpoint doesn't declare, so this works across the heterogeneous TTS
   * catalog.
   */
  private buildTextToSpeechArgs(
    modelId: string,
    params: {
      text: string;
      voice?: string;
      speed?: number;
      language?: string;
      instructions?: string;
    }
  ): Record<string, unknown> {
    const b = new FalArgsBuilder(modelId);
    if (b.has("text")) {
      b.set("text", params.text);
    } else {
      b.set("prompt", params.text)
        .set("script", params.text)
        .set("gen_text", params.text)
        .set("input", params.text);
    }
    for (const name of ["voice", "speaker"]) {
      setVoiceField(b, modelId, name, params.voice);
    }
    // Kling TTS names its voice field `voice_id`. Only an endpoint that
    // declares it gets it, so unknown endpoints keep the two fields above.
    if (b.declares("voice_id")) {
      setVoiceField(b, modelId, "voice_id", params.voice);
    }
    if (params.speed != null) b.set("speed", params.speed);
    b.set("language", params.language).set("instructions", params.instructions);
    const missing = b.missingRequired();
    if (missing.length > 0) {
      throw new Error(
        `${modelId} also needs ${missing.join(", ")}, which text-to-speech cannot supply. ` +
          "Pick a speech model that needs only text."
      );
    }
    return b.args;
  }

  /**
   * fal's chat surface is an OpenAI-compatible route
   * ({@link FAL_LLM_BASE_URL}) backed by OpenRouter, so it speaks the same
   * dialect every other gateway provider here does — with one difference: fal
   * authenticates with `Key <FAL_KEY>`, not `Bearer`, and answers 401 to the
   * Bearer form. The compat client spreads `defaultHeaders` after its own
   * Authorization, so this overrides it.
   */
  private chatProvider(): OpenAICompatProvider {
    if (this._chat) return this._chat;
    if (!this.apiKey) {
      throw new Error("FAL_API_KEY is required for chat generation");
    }
    const chat = new OpenAICompatProvider(
      {
        providerId: "fal_ai",
        apiKey: this.apiKey,
        baseURL: FAL_LLM_BASE_URL,
        defaultHeaders: { Authorization: `Key ${this.apiKey}` }
      },
      { fetchFn: this._fetch }
    );
    chat.setMessageEmitter((msg) => this.emitMessage(msg));
    this._chat = chat;
    return chat;
  }

  /**
   * Language models reachable through fal's OpenAI-compatible route. The route
   * is OpenRouter's router, so the ids it accepts are OpenRouter's ids and its
   * public catalog is the model list — fal itself publishes no `/models` for
   * this endpoint. Unreachable catalog means no language models rather than a
   * failed provider, matching how the other enumerating providers fail.
   */
  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    let rows: OpenRouterCatalogRow[];
    try {
      const response = await this._fetch(OPENROUTER_CATALOG_URL);
      if (!response.ok) return [];
      rows = decodeFalLanguageCatalog(await response.json());
    } catch (err) {
      log.warn(`Could not load the fal language-model catalog: ${err}`);
      return [];
    }

    const toolCapable = new Set<string>();
    const models: LanguageModel[] = [];
    for (const row of rows) {
      if (!isNonEmptyString(row.id)) continue;
      if (row.supported_parameters?.includes("tools")) toolCapable.add(row.id);
      models.push({ id: row.id, name: row.name ?? row.id, provider: "fal_ai" });
    }
    this._toolCapableModels = toolCapable;
    return models;
  }

  /**
   * Tool support varies model by model across a 300-model catalog, so answer
   * from what the catalog declared. Before any listing there is nothing to
   * answer from — say yes, as the base class does, rather than hiding tools
   * from a model that has them.
   */
  override async hasToolSupport(model: string): Promise<boolean> {
    return this._toolCapableModels?.has(model) ?? true;
  }

  async generateMessage(
    args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    return this.chatProvider().generateMessage(args);
  }

  async *generateMessages(
    args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    yield* this.chatProvider().generateMessages(args);
  }

  /** Chat spend accrues on the delegate; report it as this provider's own. */
  override get cost(): number {
    return super.cost + (this._chat?.cost ?? 0);
  }

  override resetCost(): void {
    super.resetCost();
    this._chat?.resetCost();
  }

  private buildTextToImageArgs(
    modelId: string,
    params: TextToImageParams
  ): Record<string, unknown> {
    if (modelId === FAL_NB3_TEXT_TO_IMAGE) return falNb3TextToImageInput(params);
    const b = new FalArgsBuilder(modelId);
    b.force("prompt", params.prompt)
      .set("output_format", "png")
      .set("quality", params.quality)
      .set("negative_prompt", params.negativePrompt)
      .set("guidance_scale", params.guidanceScale)
      .set("num_inference_steps", params.numInferenceSteps)
      .setImageSize(params.width, params.height)
      .setSize(params.aspectRatio, params.resolution);
    if (params.seed != null && params.seed !== -1) b.set("seed", params.seed);
    return b.args;
  }

  /**
   * Configure a {@link FalArgsBuilder} with the shared image-edit inputs
   * (source images + prompt + sampling knobs). Used by both image-to-image and
   * inpaint; the latter additionally attaches a mask.
   */
  private buildEditBuilder(
    modelId: string,
    imageUrls: string[],
    params: ImageToImageParams
  ): FalArgsBuilder {
    const b = new FalArgsBuilder(modelId);
    b.attachAssets("image", imageUrls)
      .force("prompt", params.prompt)
      .set("output_format", "png")
      .set("quality", params.quality)
      .set("negative_prompt", params.negativePrompt)
      .set("guidance_scale", params.guidanceScale)
      .set("num_inference_steps", params.numInferenceSteps)
      .set("strength", params.strength)
      .setImageSize(params.targetWidth, params.targetHeight)
      .setSize(params.aspectRatio, params.resolution);
    if (params.seed != null && params.seed !== -1) b.set("seed", params.seed);
    return b;
  }

  private async buildImageToImageArgs(
    modelId: string,
    images: Uint8Array[],
    params: ImageToImageParams
  ): Promise<Record<string, unknown>> {
    const urls = await this.uploadImages(images);
    if (modelId === FAL_NB3_EDIT) return falNb3EditInput(urls, params);
    return this.buildEditBuilder(modelId, urls, params).args;
  }

  /**
   * Build image-to-image args plus the inpaint mask. The mask is uploaded and
   * attached to whatever mask field the endpoint declares (`mask_url`,
   * `mask_image_url`, …) via {@link FalArgsBuilder.attachMask}.
   */
  private async buildInpaintArgs(
    modelId: string,
    images: Uint8Array[],
    params: InpaintingParams
  ): Promise<Record<string, unknown>> {
    const urls = await this.uploadImages(images);
    const [maskUrl] = await this.uploadImages([params.mask]);
    if (modelId === FAL_NB3_EDIT) {
      if (!maskUrl) throw new Error("inpainting needs a mask");
      return falNb3EditInput(urls, params, maskUrl);
    }
    const b = this.buildEditBuilder(modelId, urls, params);
    if (maskUrl) b.attachMask(maskUrl);
    return b.args;
  }

  private buildTextToVideoArgs(
    modelId: string,
    params: TextToVideoParams
  ): Record<string, unknown> {
    const b = new FalArgsBuilder(modelId);
    b.force("prompt", params.prompt)
      .set("negative_prompt", params.negativePrompt)
      .set("num_frames", params.numFrames)
      .set("duration", params.durationSeconds)
      .set("guidance_scale", params.guidanceScale)
      .setSize(params.aspectRatio, params.resolution);
    if (params.seed != null && params.seed !== -1) b.set("seed", params.seed);
    return b.args;
  }

  private async buildImageToVideoArgs(
    modelId: string,
    images: Uint8Array[],
    params: ImageToVideoParams
  ): Promise<Record<string, unknown>> {
    const urls = await this.uploadImages(images);

    const b = new FalArgsBuilder(modelId);
    b.attachAssets("image", urls);
    if (params.endImage?.length) {
      // Resolved before the upload, so a model without one fails first.
      const field = b.endFrameField();
      const [endUrl] = await this.uploadImages([params.endImage]);
      if (endUrl) b.args[field.apiName] = field.isList ? [endUrl] : endUrl;
    }
    b.set("prompt", params.prompt)
      .set("negative_prompt", params.negativePrompt)
      .set("num_frames", params.numFrames)
      .set("duration", params.durationSeconds)
      .set("guidance_scale", params.guidanceScale)
      .setSize(params.aspectRatio, params.resolution);
    if (params.seed != null && params.seed !== -1) b.set("seed", params.seed);
    return b.args;
  }

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    const client = await this.getClient();
    const modelId = params.model.id;
    const args = this.buildTextToImageArgs(modelId, params);
    this.recordRequestPayload(args);
    log.debug("FAL textToImage", { model: modelId });
    const result = await client.subscribe(modelId, {
      input: args,
      logs: true,
      onQueueUpdate: this.makeQueueUpdateHandler(),
      abortSignal: params.signal
    });
    const data = (result.data ?? result) as Record<string, unknown>;
    return this.downloadResult(extractImageUrl(data));
  }

  override async imageToImage(
    images: Uint8Array[],
    params: ImageToImageParams
  ): Promise<Uint8Array> {
    const client = await this.getClient();
    const modelId = params.model.id;
    const args = await this.buildImageToImageArgs(modelId, images, params);
    this.recordRequestPayload(args);
    log.debug("FAL imageToImage", { model: modelId });
    const result = await client.subscribe(modelId, {
      input: args,
      logs: true,
      onQueueUpdate: this.makeQueueUpdateHandler(),
      abortSignal: params.signal
    });
    const data = (result.data ?? result) as Record<string, unknown>;
    return this.downloadResult(extractImageUrl(data));
  }

  override async inpaint(
    images: Uint8Array[],
    params: InpaintingParams
  ): Promise<Uint8Array> {
    const client = await this.getClient();
    const modelId = params.model.id;
    const args = await this.buildInpaintArgs(modelId, images, params);
    this.recordRequestPayload(args);
    log.debug("FAL inpaint", { model: modelId });
    const result = await client.subscribe(modelId, {
      input: args,
      logs: true,
      onQueueUpdate: this.makeQueueUpdateHandler()
    });
    const data = (result.data ?? result) as Record<string, unknown>;
    return this.downloadResult(extractImageUrl(data));
  }

  override async inpaintImages(
    images: Uint8Array[],
    params: InpaintingParams,
    numImages: number
  ): Promise<Uint8Array[]> {
    if (numImages <= 1) {
      return [await this.inpaint(images, params)];
    }
    const client = await this.getClient();
    const modelId = params.model.id;
    const args = await this.buildInpaintArgs(modelId, images, params);
    if (new FalArgsBuilder(modelId).has("num_images")) {
      args.num_images = numImages;
    }
    this.recordRequestPayload(args);
    log.debug("FAL inpaintImages", { model: modelId, numImages });
    const result = await client.subscribe(modelId, {
      input: args,
      logs: true,
      onQueueUpdate: this.makeQueueUpdateHandler()
    });
    const data = (result.data ?? result) as Record<string, unknown>;
    const urls = extractImageUrls(data);
    return Promise.all(
      urls.map((url, index) =>
        this.downloadResult(url, undefined, { index, count: urls.length })
      )
    );
  }

  override async outpaintImage(
    images: Uint8Array[],
    params: OutpaintImageParams
  ): Promise<Uint8Array> {
    const modelId = params.model.id;
    const urls = await this.uploadImages(images);
    const b = new FalArgsBuilder(modelId);
    b.attachAssets("image", urls)
      .set("prompt", params.prompt)
      .set("negative_prompt", params.negativePrompt)
      .setSize(params.aspectRatio, null);
    setOutpaintPadding(b, params.padding);
    if (params.seed != null && params.seed !== -1) b.set("seed", params.seed);
    log.debug("FAL outpaintImage", { model: modelId });
    return this.runImageEndpoint(modelId, b.args);
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    const client = await this.getClient();
    const modelId = params.model.id;
    const args = this.buildTextToVideoArgs(modelId, params);
    this.recordRequestPayload(args);
    log.debug("FAL textToVideo", { model: modelId });
    const result = await client.subscribe(modelId, {
      input: args,
      logs: true,
      onQueueUpdate: this.makeQueueUpdateHandler(),
      abortSignal: params.signal
    });
    const data = (result.data ?? result) as Record<string, unknown>;
    return this.downloadResult(extractVideoUrl(data));
  }

  override async imageToImages(
    images: Uint8Array[],
    params: ImageToImageParams,
    numImages: number
  ): Promise<Uint8Array[]> {
    if (numImages <= 1) {
      return [await this.imageToImage(images, params)];
    }
    const client = await this.getClient();
    const modelId = params.model.id;
    const args = await this.buildImageToImageArgs(modelId, images, params);
    if (new FalArgsBuilder(modelId).has("num_images")) {
      args.num_images = numImages;
    }
    this.recordRequestPayload(args);
    log.debug("FAL imageToImages", { model: modelId, numImages });
    const result = await client.subscribe(modelId, {
      input: args,
      logs: true,
      onQueueUpdate: this.makeQueueUpdateHandler(),
      abortSignal: params.signal
    });
    const data = (result.data ?? result) as Record<string, unknown>;
    const urls = extractImageUrls(data);
    return Promise.all(
      urls.map((url, index) =>
        this.downloadResult(url, undefined, { index, count: urls.length })
      )
    );
  }

  override async textToImages(
    params: TextToImageParams,
    numImages: number
  ): Promise<Uint8Array[]> {
    if (numImages <= 1) {
      return [await this.textToImage(params)];
    }
    const client = await this.getClient();
    const modelId = params.model.id;
    const args = this.buildTextToImageArgs(modelId, params);
    if (new FalArgsBuilder(modelId).has("num_images")) {
      args.num_images = numImages;
    }
    this.recordRequestPayload(args);
    log.debug("FAL textToImages", { model: modelId, numImages });
    const result = await client.subscribe(modelId, {
      input: args,
      logs: true,
      onQueueUpdate: this.makeQueueUpdateHandler(),
      abortSignal: params.signal
    });
    const data = (result.data ?? result) as Record<string, unknown>;
    const urls = extractImageUrls(data);
    return Promise.all(
      urls.map((url, index) =>
        this.downloadResult(url, undefined, { index, count: urls.length })
      )
    );
  }

  override async imageToVideo(
    image: Uint8Array,
    params: ImageToVideoParams
  ): Promise<Uint8Array> {
    if (
      !(
        loadVideoModels(FAL_MANIFEST_PKG, FAL_MANIFEST_PATH, "fal_ai")
          .find((m) => m.id === params.model.id)
          ?.supportedTasks?.includes("image_to_video") ?? false
      )
    )
      throw new Error(
        `FAL model ${params.model.id} does not support image_to_video`
      );
    const client = await this.getClient();
    const modelId = params.model.id;
    const args = await this.buildImageToVideoArgs(modelId, [image], params);
    this.recordRequestPayload(args);
    log.debug("FAL imageToVideo", { model: modelId });
    const result = await client.subscribe(modelId, {
      input: args,
      logs: true,
      onQueueUpdate: this.makeQueueUpdateHandler(),
      abortSignal: params.signal
    });
    const data = (result.data ?? result) as Record<string, unknown>;
    return this.downloadResult(extractVideoUrl(data));
  }

  override async referenceToVideo(
    inputs: ReferenceToVideoInputs,
    params: ReferenceToVideoParams
  ): Promise<Uint8Array> {
    const images = inputs.images.filter((b) => b.length > 0);
    const videos = inputs.videos.filter((b) => b.length > 0);
    if (images.length === 0 && videos.length === 0) {
      throw new Error(
        "reference_to_video requires at least one reference image or video"
      );
    }
    const modelId = params.model.id;
    // Only images and videos are uploaded and attached below. Refuse audio
    // rather than bill a clip that ignores it.
    if ((inputs.audios ?? []).some((b) => b.length > 0)) {
      throw new Error(`FAL model ${modelId} does not support reference audio`);
    }
    const builder = new FalArgsBuilder(modelId);
    if (
      !(
        loadVideoModels(FAL_MANIFEST_PKG, FAL_MANIFEST_PATH, "fal_ai")
          .find((m) => m.id === modelId)
          ?.supportedTasks?.includes("reference_to_video") ?? false
      )
    )
      throw new Error(
        `FAL model ${modelId} does not support reference_to_video`
      );
    validateReferenceInputs(
      "FAL",
      modelId,
      inputs,
      getModelReferenceInputs(FAL_MANIFEST_PKG, FAL_MANIFEST_PATH, modelId)
    );
    const imageFields = builder.referenceAssetInputs("image");
    const videoFields = builder.referenceAssetInputs("video");
    if (images.length > 0 && imageFields.length === 0)
      throw new Error(`FAL model ${modelId} does not support reference images`);
    if (videos.length > 0 && videoFields.length === 0)
      throw new Error(`FAL model ${modelId} does not support reference videos`);
    if (params.useReferenceVideoAudio === true && videos.length === 0)
      throw new Error(
        `FAL model ${modelId} requires a reference video when audio is enabled`
      );
    if (
      params.useReferenceVideoAudio === true &&
      !builder.has("use_reference_video_audio")
    )
      throw new Error(
        `FAL model ${modelId} does not support reference video audio`
      );
    const signal = combineSignals(params.signal, params.timeoutSeconds);
    signal?.throwIfAborted();
    const imageUrls = await Promise.all(
      images.map((b) => this.upload(b, detectImageMime(b)))
    );
    const videoUrls = await Promise.all(
      videos.map((b) => this.upload(b, sniffMediaMime(b, "video/mp4")))
    );
    signal?.throwIfAborted();
    builder
      .attachReferenceAssets("image", imageUrls)
      .attachReferenceAssets("video", videoUrls)
      .set("prompt", params.prompt)
      .set("negative_prompt", params.negativePrompt)
      .set("duration", params.durationSeconds)
      .setSize(params.aspectRatio, params.resolution)
      .set("use_reference_video_audio", params.useReferenceVideoAudio);
    this.recordRequestPayload(builder.args);
    const client = await this.getClient();
    const result = await client.subscribe(modelId, {
      input: builder.args,
      logs: true,
      onQueueUpdate: this.makeQueueUpdateHandler(),
      abortSignal: signal
    });
    return this.downloadResult(
      extractVideoUrl((result.data ?? result) as Record<string, unknown>),
      signal
    );
  }

  /** Upload raw bytes to FAL storage and return the hosted URL. */
  private async upload(bytes: Uint8Array, mimeType: string): Promise<string> {
    const client = await this.getClient();
    const blob = new Blob([new Uint8Array(bytes) as Uint8Array<ArrayBuffer>], {
      type: mimeType
    });
    return client.storage.upload(blob);
  }

  /** Upload every non-empty image to FAL storage, returning the hosted URLs. */
  private async uploadImages(images: Uint8Array[]): Promise<string[]> {
    const valid = images.filter((b) => b && b.length > 0);
    return Promise.all(valid.map((b) => this.upload(b, detectImageMime(b))));
  }

  /** Run an endpoint that takes a single uploaded image and returns an image. */
  private async runImageEndpoint(
    modelId: string,
    args: Record<string, unknown>
  ): Promise<Uint8Array> {
    const client = await this.getClient();
    this.recordRequestPayload(args);
    const result = await client.subscribe(modelId, {
      input: args,
      logs: true,
      onQueueUpdate: this.makeQueueUpdateHandler()
    });
    const data = (result.data ?? result) as Record<string, unknown>;
    return this.downloadResult(extractImageUrl(data));
  }

  /** Run an endpoint that returns a video and download the bytes. */
  private async runVideoEndpoint(
    modelId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    videoUrlOf: (result: Record<string, unknown>) => string = extractVideoUrl
  ): Promise<Uint8Array> {
    const client = await this.getClient();
    this.recordRequestPayload(args);
    const result = await client.subscribe(modelId, {
      input: args,
      logs: true,
      abortSignal: signal,
      onQueueUpdate: this.makeQueueUpdateHandler()
    });
    const data = (result.data ?? result) as Record<string, unknown>;
    return this.downloadResult(videoUrlOf(data), signal);
  }

  override async upscaleImage(
    image: Uint8Array,
    params: UpscaleImageParams
  ): Promise<Uint8Array> {
    if (params.model.id === FAL_NB3_UPSAMPLE) {
      const url = await this.upload(image, detectImageMime(image));
      const data = await this.runNanoBanana3(
        FAL_NB3_UPSAMPLE,
        falNb3UpsampleInput(url, params),
        params.signal
      );
      return this.downloadResult(extractImageUrl(data), params.signal);
    }
    const { endpointId, variant } = splitTopazVariant(params.model.id);
    const url = await this.upload(image, detectImageMime(image));
    const b = new FalArgsBuilder(endpointId);
    b.attachAsset("image", url)
      .set("model", variant)
      .set("prompt", params.prompt)
      .set("upscale_factor", params.scale)
      .set("scale", params.scale)
      .set("creativity", topazCreativity(endpointId, params.creativity));
    if (params.seed != null && params.seed !== -1) b.set("seed", params.seed);
    log.debug("FAL upscaleImage", { model: endpointId, variant });
    return this.runImageEndpoint(endpointId, b.args);
  }

  /**
   * Segment an image into object masks. fal's SAM endpoints answer with mask
   * images plus loose side-channels — `scores`, `boxes` and `metadata` arrive
   * as JSON-encoded strings, and boxes are normalized `[cx, cy, w, h]` — so
   * everything past the mask list is parsed defensively and left absent when
   * it does not decode.
   */
  override async segmentImage(
    image: Uint8Array,
    params: SegmentImageParams
  ): Promise<ImageSegmentationMask[]> {
    if (image.length === 0) {
      throw new Error("segmentImage requires a non-empty image");
    }
    const modelId = params.model.id;
    if (modelId === FAL_NB3_SEGMENT) return this.segmentNanoBanana3(image, params);
    assertSegmentPromptIsUsable(modelId, params);
    const client = await this.getClient();
    const [imageUrl] = await this.uploadImages([image]);
    const args = buildSegmentImageArgs(modelId, imageUrl, params);
    this.recordRequestPayload(args);
    log.debug("FAL segmentImage", { model: modelId });
    const result = await client.subscribe(modelId, {
      input: args,
      logs: true,
      onQueueUpdate: this.makeQueueUpdateHandler(),
      abortSignal: params.signal
    });
    const data = (result.data ?? result) as Record<string, unknown>;
    const { masks, decoded, bestScore } = await collectSegmentationMasks(
      data,
      params.minConfidence
    );
    if (masks.length === 0) {
      // Three different failures end here and look alike from the caller: the
      // model found nothing, the response carries a shape this decoder does
      // not read, or every mask it did read fell under `minConfidence`. Name
      // the fields the response carried and what was decoded so they separate.
      log.warn("FAL segmentImage returned no masks", {
        model: modelId,
        responseFields: Object.keys(data),
        decodedMasks: decoded,
        minConfidence: params.minConfidence ?? null,
        bestScore
      });
    }
    return masks;
  }

  /**
   * Nano Banana 3 segment: one RGBA cutout per requested object, in order.
   * The mask is the cutout's alpha channel.
   */
  private async segmentNanoBanana3(
    image: Uint8Array,
    params: SegmentImageParams
  ): Promise<ImageSegmentationMask[]> {
    params = await nanoBanana3SegmentParams(image, params);
    const sourceSize =
      params.placement === "centered" ? null : await imageSizeOf(image);
    const [imageUrl] = await this.uploadImages([image]);
    const [markedUrl] = params.markedImage?.length
      ? await this.uploadImages([params.markedImage])
      : [];
    const data = await this.runNanoBanana3(
      FAL_NB3_SEGMENT,
      falNb3SegmentInput(imageUrl, markedUrl, params),
      params.signal
    );
    const urls = falFileUrls(data.images);
    const labels = params.objects ?? [];
    return Promise.all(
      urls.map(async (url, index) => {
        const cutout = await this.downloadResult(url, params.signal, {
          index,
          count: urls.length
        });
        return {
          ...(await alphaMaskOf(cutout, sourceSize)),
          mimeType: "image/png",
          cutout,
          label: labels[index] ?? null
        };
      })
    );
  }

  override async svgLayering(
    params: SvgLayeringParams
  ): Promise<SvgLayeringResult> {
    requireFalNanoBanana3(params.model.id, FAL_NB3_SVG_LAYERING, "svg_layering");
    const imageUrls = await this.uploadImages(params.images ?? []);
    const data = await this.runNanoBanana3(
      FAL_NB3_SVG_LAYERING,
      falNb3SvgLayeringInput(imageUrls, params),
      params.signal
    );
    const svgUrl = falFileUrl(data.svg);
    if (!svgUrl) throw new Error(`${FAL_NB3_SVG_LAYERING} returned no svg`);
    const previewUrl = falFileUrl(data.preview_image);
    const [svg, preview] = await Promise.all([
      this.downloadResult(svgUrl, params.signal),
      previewUrl ? this.downloadResult(previewUrl, params.signal) : null
    ]);
    return {
      data: svg,
      mimeType: "image/svg+xml",
      preview,
      previewMimeType: preview ? detectImageMime(preview) : null,
      description: isNonEmptyString(data.description) ? data.description : null
    };
  }

  override async videoToImage(
    video: Uint8Array,
    params: VideoToImageParams
  ): Promise<Uint8Array> {
    requireFalNanoBanana3(params.model.id, FAL_NB3_VIDEO_TO_IMAGE, "video_to_image");
    if (!video?.length) throw new Error("video_to_image needs a video");
    const videoUrl = await this.upload(
      video,
      params.videoMimeType || sniffMediaMime(video) || "video/mp4"
    );
    const imageUrls = await this.uploadImages(params.images ?? []);
    const data = await this.runNanoBanana3(
      FAL_NB3_VIDEO_TO_IMAGE,
      falNb3VideoToImageInput(videoUrl, imageUrls, params),
      params.signal
    );
    return this.downloadResult(extractImageUrl(data), params.signal);
  }

  override async decomposeLayers(
    image: Uint8Array,
    params: LayerDecompositionParams
  ): Promise<Uint8Array[]> {
    requireFalNanoBanana3(
      params.model.id,
      FAL_NB3_LAYER_DECOMPOSITION,
      "layer_decomposition"
    );
    const [imageUrl] = await this.uploadImages([image]);
    if (!imageUrl) throw new Error("layer_decomposition needs an image");
    const data = await this.runNanoBanana3(
      FAL_NB3_LAYER_DECOMPOSITION,
      falNb3LayerDecompositionInput(imageUrl, params),
      params.signal
    );
    const urls = falFileUrls(data.layers);
    if (urls.length === 0) {
      throw new Error(`${FAL_NB3_LAYER_DECOMPOSITION} returned no layers`);
    }
    return Promise.all(
      urls.map((url, index) =>
        this.downloadResult(url, params.signal, { index, count: urls.length })
      )
    );
  }

  override async densePerception(
    image: Uint8Array,
    params: DensePerceptionParams
  ): Promise<DensePerceptionResult> {
    requireFalNanoBanana3(
      params.model.id,
      FAL_NB3_DENSE_PERCEPTION,
      "dense_perception"
    );
    const [imageUrl] = await this.uploadImages([image]);
    if (!imageUrl) throw new Error("dense_perception needs an image");
    const data = await this.runNanoBanana3(
      FAL_NB3_DENSE_PERCEPTION,
      falNb3DensePerceptionInput(imageUrl, params),
      params.signal
    );
    const url = falFileUrl(data.image);
    if (!url) throw new Error(`${FAL_NB3_DENSE_PERCEPTION} returned no image`);
    const map = await this.downloadResult(url, params.signal);
    return {
      data: map,
      mimeType: detectImageMime(map),
      task: params.task,
      description: isNonEmptyString(data.description) ? data.description : null
    };
  }

  /** Run one Nano Banana 3 endpoint and return its output JSON. */
  private async runNanoBanana3(
    endpoint: string,
    input: Record<string, unknown>,
    signal: AbortSignal | undefined
  ): Promise<Record<string, unknown>> {
    this.recordRequestPayload(input);
    log.debug("FAL Nano Banana 3", { model: endpoint });
    const client = await this.getClient();
    const result = await client.subscribe(endpoint, {
      input,
      logs: true,
      onQueueUpdate: this.makeQueueUpdateHandler(),
      abortSignal: signal
    });
    return (result.data ?? result) as Record<string, unknown>;
  }

  override async removeBackground(
    image: Uint8Array,
    params: RemoveBackgroundParams
  ): Promise<Uint8Array> {
    const modelId = params.model.id;
    const url = await this.upload(image, detectImageMime(image));
    const b = new FalArgsBuilder(modelId);
    b.attachAsset("image", url).set("output_format", "png");
    log.debug("FAL removeBackground", { model: modelId });
    return this.runImageEndpoint(modelId, b.args);
  }

  override async relightImage(
    image: Uint8Array,
    params: RelightImageParams
  ): Promise<Uint8Array> {
    const modelId = params.model.id;
    const url = await this.upload(image, detectImageMime(image));
    const b = new FalArgsBuilder(modelId);
    b.attachAsset("image", url)
      .force("prompt", params.prompt)
      .set("output_format", "png")
      .set("negative_prompt", params.negativePrompt);
    if (params.seed != null && params.seed !== -1) b.set("seed", params.seed);
    log.debug("FAL relightImage", { model: modelId });
    return this.runImageEndpoint(modelId, b.args);
  }

  override async vectorizeImage(
    image: Uint8Array,
    params: VectorizeImageParams
  ): Promise<Uint8Array> {
    const modelId = params.model.id;
    const url = await this.upload(image, detectImageMime(image));
    const b = new FalArgsBuilder(modelId);
    b.attachAsset("image", url);
    log.debug("FAL vectorizeImage", { model: modelId });
    return this.runImageEndpoint(modelId, b.args);
  }

  override async videoToVideo(
    video: Uint8Array,
    params: VideoToVideoParams
  ): Promise<Uint8Array> {
    const { endpointId, variant } = splitTopazVariant(params.model.id);
    const images = params.referenceImages ?? [];
    if (images.length) {
      validateReferenceInputs("FAL", endpointId, { images, videos: [] },
        getModelReferenceInputs(FAL_MANIFEST_PKG, FAL_MANIFEST_PATH, endpointId));
    }
    params.signal?.throwIfAborted();
    const imageUrls = await Promise.all(images.map((image) => this.upload(image, detectImageMime(image))));
    const url = await this.upload(video, "video/mp4");
    const b = new FalArgsBuilder(endpointId);
    b.attachReferenceAssets("image", imageUrls);
    b.attachAsset("video", url)
      .set("model", variant)
      .set("prompt", params.prompt)
      .set("negative_prompt", params.negativePrompt)
      .set("strength", params.strength)
      .set("duration", params.durationSeconds)
      .setSize(null, params.resolution);
    if (params.seed != null && params.seed !== -1) b.set("seed", params.seed);
    log.debug("FAL videoToVideo", { model: endpointId, variant });
    return this.runVideoEndpoint(endpointId, b.args, params.signal);
  }

  override async extendVideo(
    video: Uint8Array,
    params: ExtendVideoParams
  ): Promise<Uint8Array> {
    const model = (await this.getAvailableVideoModels()).find(
      (candidate) => candidate.id === params.model.id
    );
    if (!model?.supportedTasks?.includes("extend_video")) {
      throw new Error(`Model ${params.model.id} does not support extend_video`);
    }
    const directionTasks = model.supportedTasks.filter((task) =>
      task.startsWith("extend_video_")
    );
    if (
      directionTasks.length > 0 &&
      !directionTasks.includes(`extend_video_${params.mode}`)
    ) {
      throw new Error(
        `Model ${params.model.id} does not support ${params.mode} extension`
      );
    }
    if (
      (params.mode !== "start" && params.mode !== "end") ||
      !Number.isFinite(params.durationSeconds) ||
      params.durationSeconds <= 0 ||
      (model.durations?.length &&
        !model.durations.includes(params.durationSeconds))
    ) {
      throw new Error("Choose a supported extension mode and duration.");
    }
    const entry = getFalManifestEntry(params.model.id);
    const durationField = entry?.inputFields?.find(
      (field) => (field.apiParamName ?? field.name) === "duration"
    );
    if (
      (durationField?.min !== undefined &&
        params.durationSeconds < durationField.min) ||
      (durationField?.max !== undefined &&
        params.durationSeconds > durationField.max)
    ) {
      throw new Error(
        "Choose an extension duration within the model's supported range."
      );
    }
    const duration =
      durationField?.propType === "str" &&
      typeof durationField.default === "string" &&
      /s$/i.test(durationField.default.trim())
        ? `${params.durationSeconds}s`
        : params.durationSeconds;
    const url = await this.upload(video, "video/mp4");
    const builder = new FalArgsBuilder(params.model.id);
    builder
      .attachAsset("video", url)
      .set("prompt", params.prompt)
      .set("mode", params.mode)
      .set("duration", duration);
    const output = await this.runVideoEndpoint(params.model.id, builder.args, params.signal);
    return CONTINUATION_ONLY_ENDPOINTS.has(params.model.id)
      ? appendContinuation(video, output, params.signal)
      : output;
  }

  override async upscaleVideo(
    video: Uint8Array,
    params: UpscaleVideoParams
  ): Promise<Uint8Array> {
    const { endpointId, variant } = splitTopazVariant(params.model.id);
    const url = await this.upload(video, "video/mp4");
    const b = new FalArgsBuilder(endpointId);
    b.attachAsset("video", url)
      .set("model", variant)
      .set("prompt", params.prompt)
      .set("creativity", params.creativity)
      // `upscale_factor` and `scale` name the same thing across endpoints, and
      // `target_resolution` is the rung-shaped alternative; each is written
      // only where the endpoint declares it.
      .set("upscale_factor", params.scale)
      .set("scale", params.scale)
      .set("target_resolution", params.targetResolution)
      .setSize(null, params.targetResolution);
    if (params.seed != null && params.seed !== -1) b.set("seed", params.seed);
    log.debug("FAL upscaleVideo", { model: endpointId, variant });
    return this.runVideoEndpoint(endpointId, b.args);
  }

  override async interpolateVideo(
    video: Uint8Array,
    params: InterpolateVideoParams
  ): Promise<Uint8Array> {
    const { endpointId, variant } = splitTopazVariant(params.model.id);
    const url = await this.upload(video, "video/mp4");
    const b = new FalArgsBuilder(endpointId);
    b.attachAsset("video", url)
      .set("model", variant)
      .set("output_fps", params.targetFps)
      .set("target_fps", params.targetFps)
      // AMT doubles the frame count per pass, so a factor is log2 passes;
      // Topaz takes the factor itself as a slowdown.
      .set("slowdown_factor", params.factor)
      .set(
        "recursive_interpolation_passes",
        params.factor != null && params.factor > 1
          ? Math.max(1, Math.round(Math.log2(params.factor)))
          : null
      );
    if (params.seed != null && params.seed !== -1) b.set("seed", params.seed);
    log.debug("FAL interpolateVideo", { model: endpointId, variant });
    return this.runVideoEndpoint(endpointId, b.args);
  }

  override async outpaintVideo(
    video: Uint8Array,
    params: OutpaintVideoParams
  ): Promise<Uint8Array> {
    const modelId = params.model.id;
    const url = await this.upload(video, "video/mp4");
    const b = new FalArgsBuilder(modelId);
    b.attachAsset("video", url)
      .set("prompt", params.prompt)
      .set("negative_prompt", params.negativePrompt)
      .set("expand_ratio", params.expandRatio)
      .setSize(params.aspectRatio, params.resolution);
    setOutpaintPadding(b, params.padding);
    if (params.seed != null && params.seed !== -1) b.set("seed", params.seed);
    log.debug("FAL outpaintVideo", { model: modelId });
    return this.runVideoEndpoint(modelId, b.args);
  }

  override async matteVideo(
    video: Uint8Array,
    params: MatteVideoParams
  ): Promise<Uint8Array> {
    const modelId = params.model.id;
    const prefix = `${BIREFNET_VIDEO}/`;
    if (modelId !== BIREFNET_VIDEO && !modelId.startsWith(prefix)) {
      throw new Error(
        `${modelId} cannot cut a matte: fal answers matte_video only through ${BIREFNET_VIDEO}.`
      );
    }
    const variant = modelId.startsWith(prefix)
      ? modelId.slice(prefix.length)
      : undefined;
    const url = await this.upload(video, "video/mp4");
    const b = new FalArgsBuilder(BIREFNET_VIDEO);
    b.attachAsset("video", url)
      .set("model", variant)
      .set("output_mask", true)
      .set("refine_foreground", true)
      .set("video_output_type", "X264 (.mp4)");
    log.debug("FAL matteVideo", { model: BIREFNET_VIDEO, variant });
    return this.runVideoEndpoint(
      BIREFNET_VIDEO,
      b.args,
      params.signal,
      extractMaskVideoUrl
    );
  }

  override async lipSync(
    video: Uint8Array,
    params: LipSyncParams
  ): Promise<Uint8Array> {
    const modelId = params.model.id;
    const [videoUrl, audioUrl] = await Promise.all([
      this.upload(video, params.visualMimeType ?? "video/mp4"),
      this.upload(params.audio, params.audioMimeType ?? "audio/mpeg")
    ]);
    const b = new FalArgsBuilder(modelId);
    b.attachAsset(params.visualMimeType?.startsWith("image/") ? "image" : "video", videoUrl).attachAsset("audio", audioUrl);
    if (params.seed != null && params.seed !== -1) b.set("seed", params.seed);
    log.debug("FAL lipSync", { model: modelId });
    return this.runVideoEndpoint(modelId, b.args);
  }
}

/**
 * Decode the OpenRouter catalog fal's chat route is backed by. Throws when the
 * body carries no `data` array; {@link FalProvider.getAvailableLanguageModels}
 * treats that the way it treats an unreachable catalog.
 */
export function decodeFalLanguageCatalog(
  payload: unknown
): OpenRouterCatalogRow[] {
  if (!isObjectLike(payload)) {
    throw new Error("fal language catalog is not an object");
  }
  const rows = (payload as { data?: unknown }).data;
  if (!Array.isArray(rows)) {
    throw new Error("fal language catalog has no `data` array");
  }
  return rows as OpenRouterCatalogRow[];
}

/**
 * The result-URL extractors below are the fal response decoders: every media
 * surface hands its endpoint's payload to one of them. The checked-in raw
 * fixtures in `packages/runtime/tests/fixtures/provider-contract/` run these
 * same functions, so an endpoint that renames its result field fails there.
 */
export function extractImageUrls(result: Record<string, unknown>): string[] {
  const images = result.images as Array<Record<string, unknown>> | undefined;
  if (images && images.length > 0) {
    const urls = images.map((img) => img.url as string).filter(Boolean);
    if (urls.length > 0) return urls;
  }
  const image = result.image as Record<string, unknown> | undefined;
  if (image?.url) return [image.url as string];
  throw new Error(`Unexpected FAL image response: ${JSON.stringify(result)}`);
}

/**
 * Shape the inputs a SAM endpoint declares. The prompt kinds are optional and
 * an endpoint that does not declare one simply drops it — {@link
 * FalArgsBuilder.set} writes only fields the manifest knows.
 */
function buildSegmentImageArgs(
  modelId: string,
  imageUrl: string,
  params: SegmentImageParams
): Record<string, unknown> {
  const b = new FalArgsBuilder(modelId);
  const maxMasks =
    params.maxMasks != null ? Math.max(1, params.maxMasks) : null;
  b.attachAsset("image", imageUrl)
    // The mask images are the answer; a masked copy of the source is not.
    .set("apply_mask", false)
    .set("output_format", "png")
    .set("include_scores", true)
    .set("include_boxes", true);
  if (maxMasks != null) {
    b.set("max_masks", maxMasks).set("return_multiple_masks", maxMasks > 1);
  }
  // Each prompt kind is spelled differently per endpoint, and a name the
  // endpoint does not declare is dropped rather than sent — so a prompt written
  // to one name only would be silently discarded on half the SAM catalog.
  const prompt = params.prompt?.trim();
  const hasVisualPrompt = Boolean(params.points?.length || params.box);
  if (prompt) {
    b.setFirst(SEGMENT_TEXT_PROMPT_FIELDS, prompt);
  } else if (hasVisualPrompt) {
    // An absent field takes the endpoint's own default, and sam-3.1 defaults
    // `prompt` to "wheel" — so omitting the text prompt runs a concept search
    // for a wheel and the click is ignored. Measured against the live API: a
    // point alone returns `masks: []`, the same point with `prompt: ""`
    // returns the mask at score 0.51.
    b.forceFirst(SEGMENT_TEXT_PROMPT_FIELDS, "");
  }
  if (params.points?.length) {
    b.setFirst(
      SEGMENT_POINT_PROMPT_FIELDS,
      params.points.map((p) => ({
        x: Math.round(p.x),
        y: Math.round(p.y),
        label: p.include ? 1 : 0
      }))
    );
  }
  if (params.box) {
    // fal takes box corners, not an origin and a size.
    b.setFirst(SEGMENT_BOX_PROMPT_FIELDS, [
      {
        x_min: Math.round(params.box.x),
        y_min: Math.round(params.box.y),
        x_max: Math.round(params.box.x + params.box.width),
        y_max: Math.round(params.box.y + params.box.height)
      }
    ]);
  }
  return b.args;
}

/**
 * Refuse a call whose target nothing names.
 *
 * An endpoint that declares a prompt field segments only what a prompt points
 * at, and answers an unprompted call with either a 422 (`fal-ai/sam2/image`:
 * "Please provide at least one of prompts or box_prompts") or a silent empty
 * mask list (`fal-ai/sam-3-1/image`, which fills the absent `prompt` with its
 * own default). Both cost a request and neither says what to do about it.
 * Endpoints that declare no prompt field at all — sam2/auto-segment, birefnet
 * — find objects on their own and run unprompted.
 */
function assertSegmentPromptIsUsable(
  modelId: string,
  params: SegmentImageParams
): void {
  if (params.prompt?.trim() || params.points?.length || params.box) {
    return;
  }
  const b = new FalArgsBuilder(modelId);
  const takesAPrompt = [
    ...SEGMENT_TEXT_PROMPT_FIELDS,
    ...SEGMENT_POINT_PROMPT_FIELDS,
    ...SEGMENT_BOX_PROMPT_FIELDS
  ].some((field) => b.declares(field));
  if (!takesAPrompt) {
    return;
  }
  throw new Error(
    `${modelId} needs a prompt: name what to find (for example "the dog"), ` +
      "click a point, or drag a box. To split a layer with no prompt, pick a " +
      "model that finds objects on its own, such as fal-ai/sam2/auto-segment."
  );
}

/** Text-prompt field names across fal's segmentation endpoints, in priority order. */
const SEGMENT_TEXT_PROMPT_FIELDS = [
  "prompt",
  "text_prompt",
  "text_input",
  "object"
] as const;
const SEGMENT_POINT_PROMPT_FIELDS = ["point_prompts", "prompts"] as const;
const SEGMENT_BOX_PROMPT_FIELDS = ["box_prompts"] as const;

/** A mask image, normalized out of whatever shape the endpoint returned. */
interface FalMaskImage {
  url: string;
  width: number | null;
  height: number | null;
}

/**
 * Read one mask image.
 *
 * fal is inconsistent here: a `list[Image]` field usually holds `{url, width,
 * height}` objects, but the string-typed mask fields (`combined_mask`,
 * `mask_image`) hold a bare URL, and some endpoints nest the image one level
 * down. Accepting only the object form dropped whole responses on the floor.
 */
function asFalMaskImage(value: unknown): FalMaskImage | null {
  if (isNonEmptyString(value)) {
    return { url: value, width: null, height: null };
  }
  if (!isRecord(value)) {
    return null;
  }
  if (isNonEmptyString(value.url)) {
    return {
      url: value.url,
      width: finiteNumberOrNull(value.width),
      height: finiteNumberOrNull(value.height)
    };
  }
  return asFalMaskImage(value.image);
}

/**
 * The mask images in a fal segmentation response, in the order the endpoints
 * prefer: every list field first, then the single-mask fields.
 *
 * Each endpoint names this differently — sam-3/3-1 answer with `masks`,
 * sam2/auto-segment with `individual_masks` plus a `combined_mask` URL, and
 * the single-mask endpoints (evf-sam, sam2/image, birefnet, the florence
 * variants) with one `image` or `mask_image`.
 */
function collectFalMaskImages(data: Record<string, unknown>): FalMaskImage[] {
  for (const field of ["masks", "individual_masks", "images"]) {
    const value = data[field];
    if (Array.isArray(value)) {
      const masks = value
        .map(asFalMaskImage)
        .filter((mask): mask is FalMaskImage => mask !== null);
      if (masks.length > 0) {
        return masks;
      }
    }
  }
  for (const field of ["image", "mask_image", "combined_mask", "mask"]) {
    const mask = asFalMaskImage(data[field]);
    if (mask) {
      return [mask];
    }
  }
  return [];
}

/** A side-channel field fal sends as JSON text on some endpoints and as a value on others. */
function parseFalJsonField(value: unknown): unknown {
  if (!isString(value)) {
    return value;
  }
  try {
    return JSON.parse(value);
  } catch {
    // Not JSON — the field carries an opaque string this parser has no use for.
    return null;
  }
}

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Convert one entry of fal's `boxes` output into source-image pixels. fal sends
 * normalized `[cx, cy, w, h]` (center and size, 0–1), which needs the mask's
 * own size to become a rectangle.
 */
function normalizeFalBox(
  value: unknown,
  width: number | null,
  height: number | null
): ImageBox | null {
  if (Array.isArray(value) && value.length >= 4) {
    return centerBoxToPixels(value.map(finiteNumberOrNull), width, height);
  }
  return isRecord(value) ? pixelBoxFromRecord(value) : null;
}

function centerBoxToPixels(
  [cx, cy, w, h]: (number | null)[],
  width: number | null,
  height: number | null
): ImageBox | null {
  if (cx == null || cy == null || w == null || h == null) {
    return null;
  }
  if (width == null || height == null) {
    return null;
  }
  return {
    x: Math.round((cx - w / 2) * width),
    y: Math.round((cy - h / 2) * height),
    width: Math.round(w * width),
    height: Math.round(h * height)
  };
}

function pixelBoxFromRecord(value: Record<string, unknown>): ImageBox | null {
  const x = finiteNumberOrNull(value.x);
  const y = finiteNumberOrNull(value.y);
  const width = finiteNumberOrNull(value.width);
  const height = finiteNumberOrNull(value.height);
  if (x == null || y == null || width == null || height == null) {
    return null;
  }
  return { x, y, width, height };
}

/** The label and score fal reports per mask under `metadata`. */
function falMaskMetadata(
  entries: unknown,
  index: number
): { label: string | null; score: number | null; box: unknown } {
  const list = parseFalJsonField(entries);
  const entry = Array.isArray(list) ? list[index] : index === 0 ? list : null;
  if (!isRecord(entry)) {
    return { label: null, score: null, box: null };
  }
  return {
    label: [entry.label, entry.name].find(isNonEmptyString) ?? null,
    score: finiteNumberOrNull(entry.score),
    box: entry.box ?? entry.bbox ?? entry.bounds ?? null
  };
}

/**
 * The masks a response carries, with what the decoder saw before filtering:
 * `decoded` is how many mask images it read and `bestScore` the highest
 * confidence among them, so an empty result says which of "found nothing",
 * "unread response shape" and "all below the threshold" happened.
 */
interface DecodedSegmentation {
  masks: ImageSegmentationMask[];
  decoded: number;
  bestScore: number | null;
}

async function collectSegmentationMasks(
  data: Record<string, unknown>,
  minConfidence?: number | null
): Promise<DecodedSegmentation> {
  const rawMasks = collectFalMaskImages(data);
  const scores = parseFalJsonField(data.scores);
  const boxes = parseFalJsonField(data.boxes);
  const threshold = minConfidence ?? null;

  const masks: ImageSegmentationMask[] = [];
  let bestScore: number | null = null;
  for (let i = 0; i < rawMasks.length; i++) {
    const { url, width, height } = rawMasks[i];
    const meta = falMaskMetadata(data.metadata, i);
    const confidence =
      meta.score ??
      (Array.isArray(scores) ? finiteNumberOrNull(scores[i]) : null);
    if (confidence != null && (bestScore == null || confidence > bestScore)) {
      bestScore = confidence;
    }
    if (threshold != null && confidence != null && confidence < threshold) {
      continue;
    }
    const box =
      normalizeFalBox(meta.box, width, height) ??
      (Array.isArray(boxes) ? normalizeFalBox(boxes[i], width, height) : null);
    masks.push({
      mask: await downloadInMemory(url),
      mimeType: "image/png",
      width,
      height,
      label: meta.label,
      confidence,
      box
    });
  }
  return { masks, decoded: rawMasks.length, bestScore };
}

export function extractImageUrl(result: Record<string, unknown>): string {
  return extractImageUrls(result)[0];
}

export function extractVideoUrl(result: Record<string, unknown>): string {
  // FAL video endpoints return { video: { url } } or { video_url } or { url }
  const video = result.video as Record<string, unknown> | undefined;
  if (video?.url) return video.url as string;
  if (isString(result.video_url)) return result.video_url;
  if (isString(result.url)) return result.url;
  // Some endpoints return an array of videos
  const videos = result.videos as Array<Record<string, unknown>> | undefined;
  if (videos && videos.length > 0) {
    const url = videos[0].url as string | undefined;
    if (url) return url;
  }
  throw new Error(`Unexpected FAL video response: ${JSON.stringify(result)}`);
}

export function extractAudioUrl(result: Record<string, unknown>): string {
  // FAL TTS endpoints return { audio: { url } } or { audio: "url" } or
  // { audio_url } or a bare { url }.
  const audio = result.audio as Record<string, unknown> | string | undefined;
  if (isObjectLike(audio) && isString(audio.url)) {
    return audio.url;
  }
  if (isString(audio)) return audio;
  if (isString(result.audio_url)) return result.audio_url;
  if (isString(result.url)) return result.url;
  throw new Error(`Unexpected FAL audio response: ${JSON.stringify(result)}`);
}

/** Report a queue update as endpoint progress: the queue position, then each log line. */
function forwardQueueUpdate(
  update: FalQueueUpdate,
  onProgress: (event: EndpointProgress) => void
): void {
  if (update.status === "IN_QUEUE" && update.queue_position !== undefined) {
    onProgress({ message: `Queued at position ${update.queue_position}` });
  }
  for (const entry of update.logs ?? []) onProgress({ message: entry.message });
}

/**
 * Download one result file the method returns as media. Inside a seam that
 * streams results (`persist.stream`), the body goes into the asset and the
 * answer is a marker for it; see `streamed-media.ts`.
 */
function downloadBytes(
  url: string,
  signal?: AbortSignal,
  slot?: StreamedMediaSlot,
  fetchFn?: typeof fetch
): Promise<Uint8Array> {
  return downloadResultMedia(url, {
    label: "FAL",
    ...(signal && { signal }),
    ...(slot && { slot }),
    ...(fetchFn && { fetch: fetchFn })
  });
}

/** Download one result file into memory, never into an asset. */
function downloadInMemory(url: string): Promise<Uint8Array> {
  return downloadResultBytes(url, { label: "FAL" });
}

/** The audio type of a result: the streamed asset's, or a sniff of the bytes. */
function resultAudioMime(bytes: Uint8Array): string {
  return streamedMediaOf(bytes)?.mime ?? sniffAudioMime(bytes);
}
