import { randomUUID } from "node:crypto";
import { createLogger } from "@nodetool-ai/config";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { recordGenerationReceiptAsync } from "../generation-receipt.js";
import { imageSizeOf } from "../image-codec.js";
import { sniffAudioMimeOrNull, sniffSpeechAudioMimeOrNull } from "./audio-mime.js";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { DREAMINA_SEED_AUDIO_MODELS, seedAudioNode } from "./dreamina-audio.js";
import {
  DREAMINA_CLI_PATH_SETTING,
  DreaminaCli,
  DreaminaCliError,
  DreaminaSetupError,
  escapeDreaminaPrompt,
  type DreaminaNode,
  type DreaminaOperation,
  type DreaminaUpload
} from "./dreamina-cli.js";
import {
  DREAMINA_IMAGE_MODELS,
  DREAMINA_IMAGE_RATIOS,
  DREAMINA_IMAGE_SPECS,
  DREAMINA_VIDEO_MODELS,
  DREAMINA_VIDEO_RATIOS,
  DREAMINA_VIDEO_SPECS,
  type DreaminaImageSpec
} from "./dreamina-models.js";
import { createDreaminaMusic, type DreaminaMusic } from "./dreamina-music.js";
import { pendingJobKey, pendingJobs, type DreaminaJob } from "./dreamina-pending.js";
import { checkDreaminaTab, dreaminaWebMusicApi, isIsoBmffAudio, recreateDreaminaVideo } from "./dreamina-web.js";
import { IMAGE_MIME_TO_EXT, sniffImageMime } from "./image-mime.js";
import type { EncodedAudioResult, ImageModel, Message, MusicModel, ImageToImageParams, ImageToVideoParams, NamedReferenceImage, ProviderStreamItem, ReferenceToVideoInputs, ReferenceToVideoParams, TextToImageParams, TextToMusicParams, TextToSpeechParams, TextToVideoParams, TTSModel, VideoModel, VideoToVideoParams } from "./types.js";
import { sniffVideoMimeOrNull } from "./video-mime.js";
import { validateWebMediaBytes } from "./web-provider-contract.js";

const log = createLogger("nodetool.runtime.providers.dreamina");

/** The setting that holds the most credits one generation may cost. */
export const DREAMINA_CREDIT_LIMIT_SETTING = "DREAMINA_CREDIT_LIMIT";
/** Covers ten seconds of Seedance 2.5 at 1080p (480 credits in December 2026). */
const DEFAULT_CREDIT_LIMIT = 500;
/** The canvas in the user's Dreamina account that holds every generation. */
const CANVAS_NAME = "NodeTool";
const DEFAULT_TIMEOUT_MS = 5 * 60_000;
/** Dreamina queues video for well over ten minutes at busy times. */
const VIDEO_TIMEOUT_MS = 30 * 60_000;
const DEFAULT_CLIP_SECONDS = 5;
const DEFAULT_REFERENCE_STRENGTH = 0.5;
const DOWNLOAD_ATTEMPTS = 3;
/** Dreamina's code for a job whose result it does not know itself. */
const OUTCOME_UNKNOWN_CODE = 20089;
const FAILED_STATE = /fail|reject|cancel|expire|error/i;

const AUDIO_EXTENSIONS: Record<string, string> = { "audio/mpeg": "mp3", "audio/wav": "wav", "audio/mp4": "m4a", "audio/aac": "aac", "audio/flac": "flac", "audio/ogg": "ogg" };
const VIDEO_EXTENSIONS: Record<string, string> = { "video/quicktime": "mov", "video/webm": "webm" };

/** Dreamina took no job, so nothing was charged. */
class DreaminaNotSubmittedError extends Error {}
/** A job that Dreamina itself reported as failed. Asking again for the same job cannot help. */
class DreaminaJobFailedError extends Error {}
/** Nobody can say whether the job ran: Dreamina has no record of it, or does not know its result. */
class DreaminaJobUnknownError extends Error {}

/** One generation: its media, the node that uses them, and how to recognize the same request again. */
interface Generation {
  mediaType: DreaminaNode["type"];
  uploads: DreaminaUpload[];
  /** Build the node from the ids of `uploads`, in the same order. */
  node(resourceIds: string[]): Omit<DreaminaNode, "title">;
  /** Unscoped request fingerprint; `generate()` scopes it to the active Dreamina account. */
  key: string;
  /** Pre-CLI browser pending keys that could still hold an uncollected job without a `projectId`. */
  legacyKeys?: string[];
  timeoutMs: number;
  signal?: AbortSignal | null;
}

interface VideoInputs {
  references: readonly Uint8Array[];
  videos?: readonly Uint8Array[];
  audios?: readonly Uint8Array[];
  first?: Uint8Array;
  last?: Uint8Array;
  named?: readonly NamedReferenceImage[];
}

interface InFlightGeneration {
  readonly controller: AbortController;
  readonly promise: Promise<Uint8Array>;
  readonly state: { submitId?: string; creatorActive: boolean };
  waiters: number;
}

/** Per-key in-flight coordinator so concurrent identical requests submit at most once. */
const inFlightGenerations = new Map<string, InFlightGeneration>();

function waitForSettlement(promise: Promise<unknown>, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error("Dreamina generation aborted"));
  return new Promise<void>((resolve, reject) => {
    let done = false;
    const onAbort = (): void => {
      if (done) return;
      done = true;
      reject(new Error("Dreamina generation aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(
      () => {
        if (done) return;
        done = true;
        signal?.removeEventListener("abort", onAbort);
        resolve();
      },
      () => {
        if (done) return;
        done = true;
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }
    );
  });
}

function sniffDownloadedAudioMimeOrNull(bytes: Uint8Array): string | null {
  return sniffAudioMimeOrNull(bytes) ?? (isIsoBmffAudio(bytes) ? "audio/mp4" : null);
}

const imageUpload = (bytes: Uint8Array): DreaminaUpload => ({ kind: "image", bytes, extension: IMAGE_MIME_TO_EXT[sniffImageMime(bytes) ?? ""] ?? "png" });
const videoUpload = (bytes: Uint8Array): DreaminaUpload => ({ kind: "video", bytes, extension: VIDEO_EXTENSIONS[sniffVideoMimeOrNull(bytes) ?? ""] ?? "mp4" });
const audioUpload = (bytes: Uint8Array): DreaminaUpload => ({ kind: "audio", bytes, extension: AUDIO_EXTENSIONS[sniffSpeechAudioMimeOrNull(bytes) ?? ""] ?? "mp3" });

/** The nearest Dreamina ratio to a pixel size. */
function nearestRatio(width: number, height: number): string {
  const distance = (ratio: string): number => {
    const [w, h] = ratio.split(":").map(Number);
    return Math.abs(w / h - width / height);
  };
  return DREAMINA_IMAGE_RATIOS.reduce((best, ratio) => (distance(ratio) < distance(best) ? ratio : best));
}

function imageSpec(id: string): DreaminaImageSpec {
  const spec = DREAMINA_IMAGE_SPECS.get(id);
  if (!spec) throw new Error(`Unknown Dreamina image model: ${id}. Dreamina's CLI offers ${[...DREAMINA_IMAGE_SPECS.values()].map(({ name }) => name).join(", ")}`);
  return spec;
}

/** The `--ratio` and `--resolution` for a picture. */
function imageFlags(spec: DreaminaImageSpec, params: { resolution?: string | null; aspectRatio?: string | null }, fallbackRatio: string): { ratio: string; resolution: string } {
  const ratio = params.aspectRatio || fallbackRatio;
  if (!DREAMINA_IMAGE_RATIOS.includes(ratio)) throw new Error(`Dreamina does not support aspect ratio ${ratio}. Use one of ${DREAMINA_IMAGE_RATIOS.join(", ")}`);
  const requested = params.resolution?.toLowerCase();
  // The CLI writes image resolutions in upper case.
  return { ratio, resolution: (requested && spec.resolutions.includes(requested) ? requested : "2k").toUpperCase() };
}

/** The CLI has no flag for these. The generation still runs without them. */
function warnIgnored(params: { seed?: number | null; negativePrompt?: string | null; strength?: number | null }): void {
  const ignored = [
    ...(params.seed !== undefined && params.seed !== null ? ["seed"] : []),
    ...(params.negativePrompt?.trim() ? ["negative prompt"] : []),
    ...(params.strength !== undefined && params.strength !== null && params.strength !== DEFAULT_REFERENCE_STRENGTH ? ["strength"] : [])
  ];
  if (ignored.length > 0) log.warn("Dreamina's CLI does not take every setting of this request", { ignored });
}

/**
 * Turn a start frame, an end frame and named references into omni-reference
 * input: every image becomes a reference, and the prompt opens with one
 * mention per image (`[Image 2] is Mara.`). The caller's own references keep
 * their numbers, so markers already in the prompt still point at them. Named
 * references past `limit` drop.
 */
function omniInputs(prompt: string, inputs: VideoInputs, limit: number): { prompt: string; references: Uint8Array[] } {
  const references = [...inputs.references];
  const mentions: string[] = [];
  const mention = (image: Uint8Array, says: (marker: string) => string): void => {
    references.push(image);
    mentions.push(says(`[Image ${references.length}]`));
  };
  if (inputs.first) mention(inputs.first, (m) => `${m} is the first frame.`);
  if (inputs.last) mention(inputs.last, (m) => `${m} is the last frame.`);
  for (const named of inputs.named ?? []) {
    if (references.length >= limit) {
      log.warn("Dreamina reference limit reached, dropping a named reference", { name: named.name, limit });
      continue;
    }
    mention(named.image, (m) => (named.name ? `${m} is ${named.name}.` : `${m} is a reference.`));
  }
  return { prompt: [mentions.join(" "), prompt].filter((part) => part.trim().length > 0).join("\n\n"), references };
}

const MARKER = /\[(Image|Video|Audio) (\d+)\]/g;

/** Check that every `[Image N]`, `[Video N]` and `[Audio N]` marker points at a given input. */
function assertMarkers(prompt: string, counts: Record<string, number>): void {
  for (const [marker, kind, number] of prompt.matchAll(MARKER)) {
    const count = counts[kind];
    if (Number(number) < 1 || Number(number) > count) throw new Error(`The prompt refers to ${marker} but only ${count} reference ${kind.toLowerCase()}(s) were given`);
  }
}

/** Replace each marker with the CLI's mention of the uploaded resource. */
function promptWithResources(prompt: string, resources: Record<string, string[]>): string {
  return escapeDreaminaPrompt(prompt).replace(MARKER, (_, kind: string, number: string) => `{{res:${resources[kind][Number(number) - 1]}}}`);
}

/** Dreamina's own reasons for a failed job. */
function failureOf(operation: DreaminaOperation): string {
  const resources = operation.resources ?? [];
  const reasons = [operation.submissionError, ...resources].flatMap((part) => [part?.message, ...(part?.diagnostics ?? []).map((diagnostic) => diagnostic.detail)]);
  const codes = resources.flatMap((resource) => (resource.serviceCode ? [`code ${resource.serviceCode}`] : []));
  const reason = [...new Set(reasons.filter(Boolean))].join(" ") || "Dreamina gave no reason";
  return codes.length > 0 ? `${reason} (${codes.join(", ")})` : reason;
}

function notSubmitted(operation: DreaminaOperation): boolean {
  return operation.state === "awaiting_confirmation";
}

/**
 * Dreamina (CapCut) images, video and Seed Audio through its official
 * command-line tool, on the user's own account and credits. Each generation is
 * a node on one canvas in that account. Local installs only: the CLI and its
 * login live on the user's computer.
 *
 * The CLI has no video recreate and no music. Those two still run in the
 * user's Dreamina tab, see `dreamina-web.ts`.
 */
export class DreaminaProvider extends BaseProvider {
  private readonly cli: DreaminaCli;
  private readonly creditLimit: string;
  private readonly music: DreaminaMusic = createDreaminaMusic(dreaminaWebMusicApi);

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["text_to_image", "image_to_image", "text_to_video", "image_to_video", "reference_to_video", "video_to_video", "text_to_music", "text_to_speech"];
  }

  static override requiredSecrets(): string[] { return []; }

  constructor(secrets: Record<string, unknown> = {}) {
    super(PROVIDER_IDS.DREAMINA);
    const env = typeof process !== "undefined" ? process.env : undefined;
    const secretCliPath = typeof secrets[DREAMINA_CLI_PATH_SETTING] === "string" ? secrets[DREAMINA_CLI_PATH_SETTING].trim() : "";
    const cliPath = secretCliPath || env?.[DREAMINA_CLI_PATH_SETTING]?.trim() || "";
    const rawSecretLimit = secrets[DREAMINA_CREDIT_LIMIT_SETTING];
    const secretLimit = rawSecretLimit === undefined || rawSecretLimit === null ? "" : String(rawSecretLimit).trim();
    this.cli = new DreaminaCli({ cliPath: cliPath || undefined });
    this.creditLimit = secretLimit || env?.[DREAMINA_CREDIT_LIMIT_SETTING]?.trim() || "";
  }

  async generateMessage(_args: Parameters<BaseProvider["generateMessage"]>[0]): Promise<Message> { throw new Error("dreamina does not support chat generation"); }
  // eslint-disable-next-line require-yield
  async *generateMessages(_args: Parameters<BaseProvider["generateMessages"]>[0]): AsyncGenerator<ProviderStreamItem> { throw new Error("dreamina does not support chat generation"); }

  override async getAvailableImageModels(): Promise<ImageModel[]> {
    return [...DREAMINA_IMAGE_MODELS];
  }

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    const spec = imageSpec(params.model.id);
    const flags = imageFlags(spec, params, params.width && params.height ? nearestRatio(params.width, params.height) : "1:1");
    warnIgnored(params);
    const prompt = escapeDreaminaPrompt(params.prompt);
    const nodeFlags = { mode: "t2i", model: spec.cliModel, ...flags };
    return this.generate({
      mediaType: "image",
      uploads: [],
      node: () => ({ type: "image", prompt, flags: nodeFlags }),
      key: pendingJobKey({ kind: "image", prompt, flags: nodeFlags }, []),
      timeoutMs: DEFAULT_TIMEOUT_MS,
      signal: params.signal
    });
  }

  /** The source images guide a new image that follows the prompt. Without a ratio the output follows the first source image. */
  override async imageToImage(images: Uint8Array[], params: ImageToImageParams): Promise<Uint8Array> {
    if (images.length === 0) throw new Error("imageToImage needs at least one source image");
    const spec = imageSpec(params.model.id);
    if (images.length > spec.maxSources) throw new Error(`Dreamina model ${spec.name} takes at most ${spec.maxSources} source images, not ${images.length}`);
    const size = params.targetWidth && params.targetHeight ? { width: params.targetWidth, height: params.targetHeight } : await imageSizeOf(images[0]);
    const flags = imageFlags(spec, params, nearestRatio(size.width, size.height));
    warnIgnored(params);
    const prompt = escapeDreaminaPrompt(params.prompt);
    const nodeFlags = { mode: "i2i", model: spec.cliModel, ...flags };
    return this.generate({
      mediaType: "image",
      uploads: images.map(imageUpload),
      node: (references) => ({ type: "image", prompt, flags: nodeFlags, references }),
      key: pendingJobKey({ kind: "image", prompt, flags: nodeFlags, count: images.length }, images),
      timeoutMs: DEFAULT_TIMEOUT_MS,
      signal: params.signal
    });
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return [...DREAMINA_VIDEO_MODELS];
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    return this.generateVideo(params, { references: [], named: params.references ?? [] });
  }

  /**
   * Image-to-video. Models that take references (Seedance 2.x) always render
   * in "omni reference" mode: the image, `endImage` and `references` all go in
   * as references, and the prompt names each one, starting with
   * `[Image 1] is the first frame.` Older models take the image as the first
   * frame and ignore the references.
   */
  override async imageToVideo(image: Uint8Array, params: ImageToVideoParams): Promise<Uint8Array> {
    return this.generateVideo({ ...params, prompt: params.prompt ?? "" }, { references: [], first: image, last: params.endImage ?? undefined, named: params.references ?? [] });
  }

  /**
   * Reference-to-video through Dreamina's "omni reference" mode: the images
   * condition the clip, and `[Image N]`, `[Video N]` and `[Audio N]` markers in
   * the prompt place them in the text. A reference video supplies motion or
   * camera work and a reference audio supplies the sound. Audio needs at least
   * one image or video beside it. Only the Seedance 2.x models take references.
   */
  override async referenceToVideo(inputs: ReferenceToVideoInputs, params: ReferenceToVideoParams): Promise<Uint8Array> {
    const audios = inputs.audios ?? [];
    if (inputs.images.length + inputs.videos.length === 0) throw new Error(audios.length > 0 ? "A reference audio needs at least one reference image or video beside it" : "referenceToVideo needs at least one reference image or video");
    return this.generateVideo(params, { references: inputs.images, videos: inputs.videos, audios, named: params.references ?? undefined });
  }

  /** Video recreate through a recast model, in the user's Dreamina tab. */
  override async videoToVideo(video: Uint8Array, params: VideoToVideoParams): Promise<Uint8Array> {
    return recreateDreaminaVideo(video, params);
  }

  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    return this.music.models();
  }

  /** Music, in the user's Dreamina tab. */
  override async textToMusic(params: TextToMusicParams): Promise<EncodedAudioResult> {
    await checkDreaminaTab(params.signal ?? undefined);
    return this.music.generate(params);
  }

  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    return [...DREAMINA_SEED_AUDIO_MODELS];
  }

  /** Seed Audio 1.0 and 1.5: the text is a prompt for the whole track (voices, effects, ambience, music). The voice is ignored. */
  override async textToSpeechEncoded(params: TextToSpeechParams): Promise<EncodedAudioResult> {
    const node = seedAudioNode(params);
    const data = await this.generate({
      mediaType: "audio",
      uploads: [],
      node: () => node,
      key: pendingJobKey({ kind: "audio", prompt: node.prompt, flags: node.flags }, []),
      timeoutMs: DEFAULT_TIMEOUT_MS,
      signal: params.signal
    });
    return { data, mimeType: sniffDownloadedAudioMimeOrNull(data) ?? "audio/mpeg" };
  }

  private async generateVideo(params: TextToVideoParams, requested: VideoInputs): Promise<Uint8Array> {
    const spec = DREAMINA_VIDEO_SPECS.get(params.model.id);
    if (!spec) throw new Error(`Unknown Dreamina video model: ${params.model.id}. Dreamina's CLI offers ${[...DREAMINA_VIDEO_SPECS.values()].map(({ name }) => name).join(", ")}`);
    const limits = spec.references;
    // Models that take references always render in omni-reference mode, so a
    // start frame sits beside the entity images instead of excluding them.
    const omni = limits && (requested.first || requested.named?.length) ? omniInputs(params.prompt, requested, limits.images) : null;
    if (!limits && requested.named?.length) log.debug("Dreamina model takes no references, ignoring them", { model: spec.cliModel, count: requested.named.length });
    const prompt = omni?.prompt ?? params.prompt;
    const images = omni?.references ?? requested.references;
    const videos = requested.videos ?? [];
    const audios = requested.audios ?? [];
    const first = omni ? undefined : requested.first;
    if (!omni && requested.last) throw new Error(`Dreamina model ${spec.name} does not take a last frame image`);
    if (!limits && images.length + videos.length + audios.length > 0) {
      throw new Error(`Dreamina model ${spec.name} does not take reference ${images.length > 0 ? "images" : videos.length > 0 ? "videos" : "audio"}. Use a Seedance 2.x model`);
    }
    if (limits) {
      for (const [kind, count, limit] of [["images", images.length, limits.images], ["videos", videos.length, limits.videos], ["audios", audios.length, limits.audios]] as const) {
        if (count > limit) throw new Error(`Dreamina model ${spec.name} takes at most ${limit} reference ${kind}, not ${count}`);
      }
    }
    assertMarkers(prompt, { Image: images.length, Video: videos.length, Audio: audios.length });

    const resolution = params.resolution?.toLowerCase() ?? (spec.resolutions.includes("720p") ? "720p" : spec.resolutions[0]);
    if (!spec.resolutions.includes(resolution)) throw new Error(`Dreamina model ${spec.name} does not offer ${params.resolution}. Use one of ${spec.resolutions.join(", ")}`);
    const ratio = params.aspectRatio ?? "16:9";
    if (!DREAMINA_VIDEO_RATIOS.includes(ratio)) throw new Error(`Dreamina model ${spec.name} does not offer ${ratio}. Use one of ${DREAMINA_VIDEO_RATIOS.join(", ")}`);
    const seconds = params.durationSeconds ?? DEFAULT_CLIP_SECONDS;
    if (!Number.isInteger(seconds) || seconds < spec.shortest || seconds > spec.longest) throw new Error(`Dreamina model ${spec.name} offers clips of ${spec.shortest} to ${spec.longest} whole seconds, not ${seconds}`);
    warnIgnored(params);

    const inputs = [...images, ...videos, ...audios];
    const mode = first ? "first_last_frame" : inputs.length > 0 ? "m2v" : "t2v";
    const nodeFlags = { mode, model: spec.cliModel, ratio: first ? undefined : ratio, resolution, duration: seconds };
    const legacyFields = {
      kind: "video",
      model: params.model.id,
      prompt,
      ratio,
      resolution,
      seconds,
      seed: params.seed ?? null,
      counts: [images.length, videos.length, audios.length]
    };
    const legacyKeys = [
      pendingJobKey(legacyFields, [...inputs, first, requested.last]),
      ...(omni && requested.last ? [pendingJobKey(legacyFields, [...inputs, first, undefined])] : [])
    ];
    return this.generate({
      mediaType: "video",
      uploads: first ? [imageUpload(first)] : [...images.map(imageUpload), ...videos.map(videoUpload), ...audios.map(audioUpload)],
      node: (ids) => ({
        type: "video",
        prompt: promptWithResources(prompt, { Image: ids.slice(0, images.length), Video: ids.slice(images.length, images.length + videos.length), Audio: ids.slice(images.length + videos.length) }),
        // A clip that starts on a frame takes its ratio from that frame.
        flags: nodeFlags,
        references: ids
      }),
      key: pendingJobKey(
        { kind: "video", model: spec.cliModel, prompt, flags: nodeFlags, counts: [images.length, videos.length, audios.length] },
        [...inputs, first]
      ),
      legacyKeys,
      timeoutMs: (params.timeoutSeconds ?? VIDEO_TIMEOUT_MS / 1000) * 1000,
      signal: params.signal
    });
  }

  /** Run one generation and return the bytes of its result. */
  private async generate(generation: Generation): Promise<Uint8Array> {
    const signal = generation.signal ?? undefined;
    const creditLimit = this.credits();
    const scope = await this.cli.accountScope(signal);
    const key = pendingJobKey({ scope, key: generation.key }, []);
    return this.runInFlight(key, signal, (sharedSignal, markSubmitted) =>
      this.executeGeneration(generation, scope, key, creditLimit, sharedSignal, markSubmitted)
    );
  }

  /** Coalesce concurrent identical generations onto one in-flight reservation while isolating caller aborts. */
  private async runInFlight(
    key: string,
    signal: AbortSignal | undefined,
    execute: (sharedSignal: AbortSignal, markSubmitted: (submitId: string) => Promise<void>) => Promise<Uint8Array>
  ): Promise<Uint8Array> {
    for (;;) {
      if (signal?.aborted) throw new Error("Dreamina generation aborted");
      const existing = inFlightGenerations.get(key);
      if (existing?.controller.signal.aborted) {
        await waitForSettlement(existing.promise, signal);
        continue;
      }

      let flight: InFlightGeneration;
      let isCreator = false;
      if (existing) {
        flight = existing;
      } else {
        isCreator = true;
        const controller = new AbortController();
        const state: { submitId?: string; creatorActive: boolean } = { creatorActive: true };
        const promise = Promise.resolve()
          .then(() =>
            execute(controller.signal, async (submitId) => {
              state.submitId = submitId;
              if (state.creatorActive) {
                await recordGenerationReceiptAsync({ provider_request_id: submitId });
              }
            })
          )
          .finally(() => {
            if (inFlightGenerations.get(key) === created) inFlightGenerations.delete(key);
          });
        // Prevent unhandled rejection if every waiter aborts before the shared flight settles.
        promise.catch(() => undefined);
        const created: InFlightGeneration = { controller, promise, state, waiters: 0 };
        inFlightGenerations.set(key, created);
        flight = created;
      }

      flight.waiters += 1;
      let result: Uint8Array;
      try {
        result = await new Promise<Uint8Array>((resolve, reject) => {
          let settled = false;
          const onAbort = (): void => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener("abort", onAbort);
            if (isCreator) flight.state.creatorActive = false;
            flight.waiters -= 1;
            if (flight.waiters === 0 && !flight.controller.signal.aborted) {
              flight.controller.abort();
            }
            reject(new Error("Dreamina generation aborted"));
          };

          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener("abort", onAbort, { once: true });

          flight.promise.then(
            (bytes) => {
              if (settled) return;
              settled = true;
              signal?.removeEventListener("abort", onAbort);
              flight.waiters -= 1;
              resolve(bytes);
            },
            (error) => {
              if (settled) return;
              settled = true;
              signal?.removeEventListener("abort", onAbort);
              flight.waiters -= 1;
              reject(error);
            }
          );
        });
      } catch (error) {
        if (!isCreator && !signal?.aborted && flight.state.submitId) {
          await recordGenerationReceiptAsync({ provider_request_id: flight.state.submitId });
        }
        throw error;
      }
      if (!isCreator && flight.state.submitId) {
        await recordGenerationReceiptAsync({ provider_request_id: flight.state.submitId });
      }
      return result;
    }
  }

  private async executeGeneration(
    generation: Generation,
    scope: string,
    key: string,
    creditLimit: number,
    signal: AbortSignal,
    markSubmitted: (submitId: string) => Promise<void>
  ): Promise<Uint8Array> {
    if (signal.aborted) throw new Error("Dreamina generation aborted");

    const earlier = pendingJobs().find(key);
    if (earlier) {
      if (!earlier.projectId) {
        throw new DreaminaJobUnknownError(
          `Dreamina already has an uncollected job ${earlier.submitId} without a canvas id for this request. Check your Dreamina history before generating again to avoid duplicate charges`
        );
      }
      const collected = await this.collectEarlier(
        key,
        { ...earlier, projectId: earlier.projectId },
        generation.mediaType,
        generation.timeoutMs,
        signal,
        markSubmitted
      );
      if (collected) return collected;
    }

    for (const legacyKey of generation.legacyKeys ?? []) {
      const legacy = pendingJobs().find(legacyKey);
      if (legacy && !legacy.projectId) {
        throw new DreaminaJobUnknownError(
          `Dreamina already has an uncollected browser-submitted job ${legacy.submitId} for this request. Check your Dreamina history before generating again to avoid duplicate charges`
        );
      }
    }

    const projectId = await this.cli.canvas(CANVAS_NAME, scope);
    if (signal.aborted) throw new Error("Dreamina generation aborted");
    const resourceIds: string[] = [];
    for (const media of generation.uploads) resourceIds.push(await this.cli.upload(projectId, media, signal));
    if (signal.aborted) throw new Error("Dreamina generation aborted");
    const content = generation.node(resourceIds);
    const node: DreaminaNode = { ...content, title: `NodeTool ${content.type} ${new Date().toISOString().slice(0, 16)}` };
    const job = { projectId, submitId: randomUUID() };
    // Recorded before the submit: a submit whose answer is lost may still run.
    pendingJobs().add(key, job);
    try {
      await this.submit(job, node, creditLimit, signal, markSubmitted);
      return await this.collect(job, node.type, key, generation.timeoutMs, signal);
    } catch (error) {
      // Only errors that prove no job is running drop the record. Uncertain
      // outcomes (DreaminaJobUnknownError, timeouts, cancels, download failures)
      // keep the record so a retry reconciles instead of paying twice.
      const settled = error instanceof DreaminaNotSubmittedError || error instanceof DreaminaJobFailedError;
      if (settled) pendingJobs().remove(key, job.submitId);
      throw error;
    }
  }

  private credits(): number {
    if (!this.creditLimit) return DEFAULT_CREDIT_LIMIT;
    const limit = Number(this.creditLimit);
    if (!Number.isInteger(limit) || limit < 0) throw new Error(`${DREAMINA_CREDIT_LIMIT_SETTING} must be a whole number of credits, not ${this.creditLimit}`);
    return limit;
  }

  /**
   * Submit the job once. A submit without a clear answer may still run and
   * cost credits, so the job is looked up by its id and never sent again.
   */
  private async submit(
    job: Required<DreaminaJob>,
    node: DreaminaNode,
    creditLimit: number,
    signal: AbortSignal | undefined,
    markSubmitted: (submitId: string) => Promise<void>
  ): Promise<void> {
    const { projectId, submitId } = job;
    try {
      await this.cli.submit(projectId, node, submitId, creditLimit, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      if (error instanceof DreaminaCliError && error.priceRefused) {
        const price = error.requiredCredits === undefined ? "Dreamina could not state the price of this generation" : `This generation can cost ${error.requiredCredits} Dreamina credits, and the limit is ${creditLimit}`;
        throw new DreaminaNotSubmittedError(`${price}. Nothing was spent. Change ${DREAMINA_CREDIT_LIMIT_SETTING} in the settings to allow it`, { cause: error });
      }
      if (error instanceof DreaminaSetupError || (error instanceof DreaminaCliError && error.nothingSubmitted)) throw new DreaminaNotSubmittedError(reason, { cause: error });
      log.warn("Dreamina submit has no clear answer, looking the job up by id", { submitId, error: reason });
      const found = await this.cli.locate(projectId, submitId, { fresh: true, signal });
      if (!found) throw new DreaminaJobUnknownError(`${reason}. Dreamina has no record of the job ${submitId}, so it probably did not start. Look at the ${CANVAS_NAME} canvas in Dreamina before you generate again`, { cause: error });
      if (notSubmitted(found)) throw new DreaminaNotSubmittedError(reason, { cause: error });
    }
    log.info("Dreamina generation submitted", { submitId });
    // The id tells the caller that credits are in use.
    await markSubmitted(submitId);
  }

  /** Wait for the job and download its result. */
  private async collect(job: Required<DreaminaJob>, type: DreaminaNode["type"], key: string, timeoutMs: number, signal?: AbortSignal): Promise<Uint8Array> {
    const { projectId, submitId } = job;
    const operation = await this.cli.wait(projectId, submitId, timeoutMs, signal);
    if (!operation) {
      throw new Error(`Dreamina generation ${submitId} is not finished after ${timeoutMs / 1000}s. The job keeps running on Dreamina; the same request picks it up again instead of paying for a new one`);
    }
    const resources = operation.resources ?? [];
    if (resources.some((resource) => resource.serviceCode === OUTCOME_UNKNOWN_CODE)) {
      throw new DreaminaJobUnknownError(`Dreamina does not know the result of the job ${submitId}. Look at the ${CANVAS_NAME} canvas in Dreamina before you generate again`);
    }
    const result = FAILED_STATE.test(operation.state ?? "") ? undefined : resources.find((resource) => resource.resourceId && !FAILED_STATE.test(resource.state ?? ""));
    if (!result?.resourceId) throw new DreaminaJobFailedError(`Dreamina generation failed: ${failureOf(operation)}`);
    const bytes = await this.download(projectId, result.resourceId, signal);
    // The CLI saves M4A audio in an ISO container, which the shared check reads as video.
    if (type !== "audio" || !sniffDownloadedAudioMimeOrNull(bytes)) validateWebMediaBytes({ provider: "dreamina", mediaType: type, bytes });
    pendingJobs().remove(key, submitId);
    return bytes;
  }

  /** The result is paid for, so a failed download is worth another try. */
  private async download(projectId: string, resourceId: string, signal?: AbortSignal): Promise<Uint8Array> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.cli.download(projectId, resourceId, signal);
      } catch (error) {
        if (attempt === DOWNLOAD_ATTEMPTS || !(error instanceof DreaminaCliError)) throw error;
        log.warn("Dreamina download failed, trying again", { attempt, error: error.message });
      }
    }
  }

  /**
   * Collect the job an identical earlier request left behind. Returns null
   * when that job failed or never started, so a new one may be submitted.
   */
  private async collectEarlier(
    key: string,
    job: Required<DreaminaJob>,
    mediaType: DreaminaNode["type"],
    timeoutMs: number,
    signal: AbortSignal | undefined,
    markSubmitted: (submitId: string) => Promise<void>
  ): Promise<Uint8Array | null> {
    const { projectId, submitId } = job;
    log.info("Dreamina picks up the earlier job for this request", { submitId });
    const found = await this.cli.locate(projectId, submitId, { fresh: false, signal });
    if (!found) {
      throw new DreaminaJobUnknownError(`Dreamina has no record of the earlier job ${submitId} for this request. Look at the ${CANVAS_NAME} canvas in Dreamina before trying again`);
    }
    if (notSubmitted(found)) {
      pendingJobs().remove(key, submitId);
      return null;
    }
    await markSubmitted(submitId);
    try {
      return await this.collect(job, mediaType, key, timeoutMs, signal);
    } catch (error) {
      if (!(error instanceof DreaminaJobFailedError)) throw error;
      pendingJobs().remove(key, submitId);
      log.warn("The earlier Dreamina job failed, submitting a new one", { submitId, error: error.message });
      return null;
    }
  }
}
