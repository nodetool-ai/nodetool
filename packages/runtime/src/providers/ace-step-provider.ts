/**
 * ACE-Step 1.5 provider: the `ace_step` provider id.
 *
 * Talks to the HTTP API server a user runs with `python -m acestep.api_server`
 * (https://github.com/ace-step/ACE-Step-1.5/blob/main/docs/en/API.md). Every
 * task is one `POST /release_task`, polled with `POST /query_result` and
 * downloaded from the `/v1/audio?path=…` link the result names.
 *
 * `ACE_STEP_API_URL` names the server (its default is
 * `http://127.0.0.1:8001`). `ACE_STEP_API_KEY` is the server's optional
 * `ACESTEP_API_KEY`, sent as a bearer token.
 *
 * Task types: `text2music` backs {@link textToMusic}, `cover` backs
 * {@link musicCover}, and `repaint`, `lego` and `extract` back
 * {@link musicInpaint}'s `replace`, `layer` and `extract` modes. Turbo models
 * only run `text2music`, `repaint` and `cover`, so `lego` and `extract` are
 * listed on base models only.
 */

import { createLogger } from "@nodetool-ai/config";
import { isRecord } from "@nodetool-ai/protocol";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { sleep } from "./http-transport.js";
import { sniffAudioMime } from "./audio-mime.js";
import type {
  EncodedAudioResult,
  Message,
  MusicCoverParams,
  MusicInpaintParams,
  MusicModel,
  MusicTask,
  TextToMusicParams
} from "./types.js";

const log = createLogger("nodetool.runtime.providers.ace_step");

export const ACE_STEP_DEFAULT_URL = "http://127.0.0.1:8001";

/** Overall deadline for one task when the caller sets none. */
const DEFAULT_TIMEOUT_SECONDS = 1800;
const POLL_INTERVAL_MS = 2000;

/** Output containers the server writes (`audio_format`). */
const AUDIO_FORMATS: ReadonlySet<string> = new Set([
  "flac",
  "mp3",
  "opus",
  "aac",
  "wav",
  "wav32"
]);

/** Part names `lego` and `extract` accept (`acestep/constants.py` TRACK_NAMES). */
export const ACE_STEP_TRACK_NAMES: readonly string[] = [
  "woodwinds",
  "brass",
  "fx",
  "synth",
  "strings",
  "percussion",
  "keyboard",
  "guitar",
  "bass",
  "drums",
  "backing_vocals",
  "vocals"
];

/**
 * Every checkpoint runs these. Inside `music_inpaint`, the `layer` and
 * `extract` modes need a base (non-turbo) checkpoint, checked per call.
 */
const MODEL_TASKS: readonly MusicTask[] = [
  "text_to_music",
  "music_cover",
  "music_inpaint"
];

type AceTaskType = "text2music" | "cover" | "repaint" | "lego" | "extract";

interface AceStepProviderOptions {
  fetchFn?: typeof fetch;
  /** Poll interval override, for tests. */
  pollIntervalMs?: number;
}

/** A source or reference file sent as a multipart part. */
interface AcePart {
  bytes: Uint8Array;
  mimeType: string;
}

interface AceTask {
  taskType: AceTaskType;
  model: string;
  fields: Record<string, string | number | boolean | undefined | null>;
  srcAudio?: AcePart;
  referenceAudio?: AcePart;
  audioFormat?: string | null;
  seed?: number | null;
  timeoutSeconds?: number | null;
  signal?: AbortSignal;
}

function extensionFor(mimeType: string): string {
  if (mimeType.includes("wav")) return "wav";
  if (mimeType.includes("flac")) return "flac";
  if (mimeType.includes("ogg") || mimeType.includes("opus")) return "ogg";
  if (mimeType.includes("aac") || mimeType.includes("mp4")) return "m4a";
  return "mp3";
}

function sourcePart(bytes: Uint8Array, mimeType?: string | null): AcePart {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new Error("ACE-Step needs source audio");
  }
  return { bytes, mimeType: mimeType || sniffAudioMime(bytes) };
}

export class AceStepProvider extends BaseProvider {
  static requiredSecrets(): string[] {
    return ["ACE_STEP_API_URL"];
  }

  readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly _fetch: typeof fetch;
  private readonly pollIntervalMs: number;

  constructor(
    secrets: { ACE_STEP_API_URL?: string; ACE_STEP_API_KEY?: string },
    options: AceStepProviderOptions = {}
  ) {
    super("ace_step");
    const raw = secrets.ACE_STEP_API_URL?.trim() || ACE_STEP_DEFAULT_URL;
    let end = raw.length;
    while (end > 0 && raw[end - 1] === "/") {
      end--;
    }
    this.baseUrl = raw.slice(0, end);
    this.apiKey = secrets.ACE_STEP_API_KEY?.trim() || undefined;
    this._fetch = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  }

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["text_to_music", "music_cover", "music_inpaint"];
  }

  getContainerEnv(): Record<string, string> {
    const env: Record<string, string> = { ACE_STEP_API_URL: this.baseUrl };
    if (this.apiKey) env.ACE_STEP_API_KEY = this.apiKey;
    return env;
  }

  generateMessage(
    _args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    throw new Error("ace_step does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): ReturnType<BaseProvider["generateMessages"]> {
    throw new Error("ace_step does not support chat generation");
  }

  private headers(): Record<string, string> {
    return this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {};
  }

  /**
   * The DiT models the server has loaded (`GET /v1/models`). An unreachable
   * server lists none, so the picker does not offer a model that cannot run.
   */
  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    let body: unknown;
    try {
      const response = await this._fetch(`${this.baseUrl}/v1/models`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) {
        log.warn("ACE-Step model list failed", { status: response.status });
        return [];
      }
      body = await response.json();
    } catch (error) {
      log.warn("ACE-Step server unreachable", {
        url: this.baseUrl,
        error: error instanceof Error ? error.message : String(error)
      });
      return [];
    }
    const data = isRecord(body) && isRecord(body.data) ? body.data : undefined;
    const models = Array.isArray(data?.models) ? data.models : [];
    return models
      .map((entry) => (isRecord(entry) ? entry.name : undefined))
      .filter((name): name is string => typeof name === "string" && !!name)
      .map((name) => ({
        id: name,
        name: `ACE-Step ${name}`,
        provider: "ace_step",
        supportedTasks: [...MODEL_TASKS]
      }));
  }

  override async textToMusic(
    params: TextToMusicParams
  ): Promise<EncodedAudioResult> {
    if (!params.prompt) throw new Error("prompt must not be empty");
    return this.runTask({
      taskType: "text2music",
      model: params.model.id,
      fields: {
        prompt: params.prompt,
        lyrics: params.lyrics ?? undefined,
        audio_duration: params.durationSeconds ?? undefined
      },
      audioFormat: params.audioFormat,
      seed: params.seed,
      timeoutSeconds: params.timeoutSeconds,
      signal: params.signal
    });
  }

  override async musicCover(
    source: Uint8Array,
    params: MusicCoverParams
  ): Promise<EncodedAudioResult> {
    return this.runTask({
      taskType: "cover",
      model: params.model.id,
      fields: {
        prompt: params.prompt ?? undefined,
        lyrics: params.lyrics ?? undefined,
        audio_cover_strength: params.strength ?? undefined
      },
      srcAudio: sourcePart(source, params.sourceMimeType),
      referenceAudio: params.styleReference?.byteLength
        ? sourcePart(params.styleReference)
        : undefined,
      audioFormat: params.audioFormat,
      seed: params.seed,
      timeoutSeconds: params.timeoutSeconds,
      signal: params.signal
    });
  }

  override async musicInpaint(
    source: Uint8Array,
    params: MusicInpaintParams
  ): Promise<EncodedAudioResult> {
    const mode = params.mode ?? "replace";
    const fields: AceTask["fields"] = {
      prompt: params.prompt ?? undefined,
      lyrics: params.lyrics ?? undefined
    };
    let taskType: AceTaskType;
    if (mode === "replace") {
      taskType = "repaint";
      fields.repainting_start = params.startSeconds ?? 0;
      fields.repainting_end = params.endSeconds ?? -1;
      fields.chunk_mask_mode = "explicit";
    } else {
      if (/turbo/i.test(params.model.id)) {
        throw new Error(
          `ACE-Step ${mode} needs a base model; ${params.model.id} is a turbo model`
        );
      }
      const track = params.track?.trim();
      if (!track || !ACE_STEP_TRACK_NAMES.includes(track)) {
        throw new Error(
          `ACE-Step ${mode} needs track set to one of: ${ACE_STEP_TRACK_NAMES.join(", ")}`
        );
      }
      taskType = mode === "layer" ? "lego" : "extract";
      fields.track_name = track;
      if (params.startSeconds != null || params.endSeconds != null) {
        fields.repainting_start = params.startSeconds ?? 0;
        fields.repainting_end = params.endSeconds ?? -1;
      }
    }
    return this.runTask({
      taskType,
      model: params.model.id,
      fields,
      srcAudio: sourcePart(source, params.sourceMimeType),
      audioFormat: params.audioFormat,
      seed: params.seed,
      timeoutSeconds: params.timeoutSeconds,
      signal: params.signal
    });
  }

  /** Submit one task, wait for it, and download its first audio file. */
  private async runTask(task: AceTask): Promise<EncodedAudioResult> {
    const timeoutSeconds = task.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
    const deadline = AbortSignal.timeout(timeoutSeconds * 1000);
    const signal = task.signal
      ? AbortSignal.any([task.signal, deadline])
      : deadline;

    const form = new FormData();
    form.append("task_type", task.taskType);
    if (task.model) form.append("model", task.model);
    form.append("batch_size", "1");
    const format = task.audioFormat?.toLowerCase();
    form.append("audio_format", format && AUDIO_FORMATS.has(format) ? format : "mp3");
    if (task.seed != null && task.seed >= 0) {
      form.append("use_random_seed", "false");
      form.append("seed", String(Math.trunc(task.seed)));
    }
    for (const [name, value] of Object.entries(task.fields)) {
      if (value === undefined || value === null || value === "") continue;
      form.append(name, String(value));
    }
    for (const [name, part] of [
      ["src_audio", task.srcAudio],
      ["reference_audio", task.referenceAudio]
    ] as const) {
      if (!part) continue;
      form.append(
        name,
        new Blob([new Uint8Array(part.bytes)], { type: part.mimeType }),
        `${name}.${extensionFor(part.mimeType)}`
      );
    }

    log.debug("ACE-Step release_task", {
      task_type: task.taskType,
      model: task.model
    });
    // A job-creating POST gets one attempt: the server may have queued it.
    const submitted = await this.postJson("/release_task", form, signal);
    const taskId = isRecord(submitted) ? submitted.task_id : undefined;
    if (typeof taskId !== "string" || !taskId) {
      throw new Error(
        `ACE-Step release_task returned no task_id: ${JSON.stringify(submitted)}`
      );
    }
    const file = await this.waitForFile(taskId, signal);
    return this.download(file, signal);
  }

  private async waitForFile(
    taskId: string,
    signal: AbortSignal
  ): Promise<string> {
    for (;;) {
      if (signal.aborted) {
        throw new Error(`ACE-Step task ${taskId} timed out or was cancelled`);
      }
      const data = await this.postJson(
        "/query_result",
        JSON.stringify({ task_id_list: [taskId] }),
        signal
      );
      const entry = Array.isArray(data)
        ? data.find((item) => isRecord(item) && item.task_id === taskId)
        : undefined;
      const status = isRecord(entry) ? Number(entry.status) : 0;
      if (status === 2) {
        throw new Error(
          `ACE-Step task ${taskId} failed: ${isRecord(entry) ? JSON.stringify(entry.result ?? entry.error ?? "") : ""}`
        );
      }
      if (status === 1 && isRecord(entry)) {
        const file = firstResultFile(entry.result);
        if (!file) {
          throw new Error(`ACE-Step task ${taskId} succeeded with no file`);
        }
        return file;
      }
      await sleep(this.pollIntervalMs, signal);
    }
  }

  /**
   * Download a result file. The server names it as a path on itself; a link to
   * any other origin is refused, so a result can never send this provider to a
   * host the user did not configure.
   */
  private async download(
    file: string,
    signal: AbortSignal
  ): Promise<EncodedAudioResult> {
    const url = new URL(file, `${this.baseUrl}/`);
    if (url.origin !== new URL(this.baseUrl).origin) {
      throw new Error(`ACE-Step result file is not on the server: ${file}`);
    }
    const response = await this._fetch(url, { headers: this.headers(), signal });
    if (!response.ok) {
      throw new Error(`ACE-Step download failed: ${response.status}`);
    }
    const data = new Uint8Array(await response.arrayBuffer());
    return { data, mimeType: sniffAudioMime(data) };
  }

  /** POST to the server and unwrap its `{ data, code, error }` envelope. */
  private async postJson(
    path: string,
    body: FormData | string,
    signal: AbortSignal
  ): Promise<unknown> {
    const headers = this.headers();
    if (typeof body === "string") headers["Content-Type"] = "application/json";
    const response = await this._fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers,
      body,
      signal
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`ACE-Step ${path} failed: ${response.status} ${text}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`ACE-Step ${path} returned non-JSON: ${text.slice(0, 200)}`);
    }
    if (!isRecord(parsed)) {
      throw new Error(`ACE-Step ${path} returned an unexpected body`);
    }
    if (parsed.error) {
      throw new Error(`ACE-Step ${path} error: ${String(parsed.error)}`);
    }
    return parsed.data;
  }
}

/** The first `file` in a `query_result` entry's `result`, a JSON string list. */
function firstResultFile(result: unknown): string | undefined {
  let items: unknown = result;
  if (typeof result === "string") {
    try {
      items = JSON.parse(result);
    } catch {
      return undefined;
    }
  }
  const list = Array.isArray(items) ? items : [items];
  for (const item of list) {
    if (isRecord(item) && typeof item.file === "string" && item.file) {
      return item.file;
    }
  }
  return undefined;
}
