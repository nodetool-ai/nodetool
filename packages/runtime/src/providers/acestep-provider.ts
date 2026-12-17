/**
 * Music mode generation with acestep.cpp's `ace-server` (MUSIC-MODE.md
 * section 12).
 *
 * The provider starts a local
 * `ace-server` on demand (`acestep-server.ts`), or talks to a remote one named
 * by `ACESTEP_SERVER_URL` (BE-7). Every request and response shape here
 * follows acestep.cpp at commit 07abf07: `tools/ace-server.cpp` for the
 * endpoints and `src/request.h` for the `AceRequest` fields.
 *
 * Text-to-music and lego run `POST /lm` and then `POST /synth` with the
 * requests `/lm` returns (MF13). Repaint runs `/synth` only, and so does a
 * replay with stored audio codes. Every `/synth` asks for `wav32`, the one
 * output `ace-server` does not renormalise (MF4).
 *
 * The provider runs its own jobs one at a time per backend. `ace-server` has
 * a FIFO queue, but a text-to-music job is two backend jobs, and a second
 * request's `/lm` would otherwise run between the first request's `/lm` and
 * `/synth`. Serialising here keeps JB-3 ("runs after it") true and lets the
 * provider report `queued` exactly while an earlier job of its own is
 * unfinished, which the backend cannot (its `GET /job` has no queued state,
 * `ace-server.cpp:206-211`).
 */
import {
  ACESTEP_DIT_MODELS,
  aceServerPath,
  aceStepModelStatus,
  createLogger,
  importNodeBuiltin,
  runtimeLocations
} from "@nodetool-ai/config";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { ACESTEP_PROVIDER_ID } from "./defaults.js";
export { ACESTEP_PROVIDER_ID };
import type {
  Message,
  EncodedAudioResult,
  MusicModel,
  MusicCoverParams,
  MusicInpaintParams,
  TextToMusicParams,
  ProviderStreamItem
} from "./types.js";
import { probeMedia } from "../media/probe.js";
import { ACESTEP_TURBO_DIT, ACESTEP_REPO_ID, aceStepDitFor } from "./acestep-models.js";
import {
  AceServerSupervisor,
  abortable,
  sleep,
  type AceServerInstance,
  type AceServerLaunch
} from "./acestep-server.js";
import { resolveHubFile } from "./hf-hub-file.js";

const log = createLogger("nodetool.runtime.providers.acestep");

/** The pinned acestep.cpp commit (MUSIC-MODE.md MF14). */
export const ACESTEP_COMMIT = "07abf07";
export const ACESTEP_BACKEND = `acestep.cpp@${ACESTEP_COMMIT}`;

const POLL_INTERVAL_MS = 250;
const CANCEL_WAIT_MS = 5000;
/** How long a failed request waits for the child's exit event. */
const EXIT_GRACE_MS = 2000;
const UINT32_MAX = 0xffffffff;

const INSTALL_HINT =
  "Install ACE-Step in Settings › Packages, set ACESTEP_SERVER_PATH to an ace-server binary, " +
  "or set ACESTEP_SERVER_URL to a running ace-server.";

/** Where an installed `ace-server` and its models live. */
export interface AceStepInstall {
  binary: string | null;
  modelsDir: string | null;
}

/**
 * Finds the installed `ace-server` and models folder. The default checks the
 * ACE-Step package's install locations, then PATH and the Hugging Face cache.
 */
export type AceStepInstallLocator = () => Promise<AceStepInstall>;

/**
 * What the provider resolved for its user: a remote server, or the local
 * binary and models folder it would launch. The setup status reads this, so
 * it reports the same install the provider uses.
 */
export interface AceStepResolution {
  remote: boolean;
  binary: string | null;
  modelsDir: string | null;
}

export interface AceStepProviderSecrets {
  ACESTEP_SERVER_PATH?: string;
  ACESTEP_MODELS_DIR?: string;
  ACESTEP_SERVER_URL?: string;
  ACESTEP_KEEP_LOADED?: string;
}

export interface AceStepProviderOptions {
  supervisor?: AceServerSupervisor;
  locateInstall?: AceStepInstallLocator;
  pollIntervalMs?: number;
}

type AceTask = "text2music" | "cover" | "repaint" | "lego" | "extract";
const supportedTasks = ["text_to_music", "music_cover", "music_inpaint"] as const;

/** Fields sent to ace-server. */
type AceRequest = Record<string, unknown>;

/** The backend lost a job: the process exited or `GET /job` forgot the id. */
class LostJobError extends Error {}

const defaultSupervisor = new AceServerSupervisor();

/** Tail of each backend's own job chain, keyed by backend. */
const ownQueues = new Map<string, Promise<void>>();

export class AceStepProvider extends BaseProvider {
  static requiredSecrets(): string[] {
    return [];
  }

  private readonly serverPath?: string;
  private readonly modelsDir?: string;
  private readonly remoteUrl?: string;
  private readonly keepLoaded: boolean;
  private readonly supervisor: AceServerSupervisor;
  private readonly locateInstall: AceStepInstallLocator;
  private readonly pollIntervalMs: number;

  constructor(secrets: AceStepProviderSecrets = {}, options: AceStepProviderOptions = {}) {
    super(ACESTEP_PROVIDER_ID);
    const env = typeof process !== "undefined" ? process.env : {};
    const setting = (name: keyof AceStepProviderSecrets): string | undefined =>
      secrets[name]?.trim() || env[name]?.trim() || undefined;
    this.serverPath = setting("ACESTEP_SERVER_PATH");
    this.modelsDir = setting("ACESTEP_MODELS_DIR");
    this.remoteUrl = setting("ACESTEP_SERVER_URL");
    this.keepLoaded = /^(1|true|yes|on)$/i.test(setting("ACESTEP_KEEP_LOADED") ?? "");
    this.supervisor = options.supervisor ?? defaultSupervisor;
    this.locateInstall = options.locateInstall ?? defaultAceStepInstall;
    this.pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  }

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return supportedTasks;
  }

  async generateMessage(_args: Parameters<BaseProvider["generateMessage"]>[0]): Promise<Message> {
    throw new Error("ACE-Step does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    throw new Error("ACE-Step does not support chat generation");
  }

  override async unavailableReason(): Promise<string | null> {
    if (this.remoteUrl) {
      try {
        remoteBaseUrl(this.remoteUrl);
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }
    try {
      await this.localLaunch();
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  /**
   * Every ACE-Step 1.5 DiT in the catalog. For a local `ace-server` each model
   * carries its file in the GGUF repository, so the model picker can download
   * one that is missing. A remote server manages its own files.
   */
  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    const local = this.remoteUrl ? null : await this.resolution();
    const onDisk = local?.modelsDir ? await ggufFiles(local.modelsDir) : new Set<string>();
    return Promise.all(
      ACESTEP_DIT_MODELS.map(async (dit): Promise<MusicModel> => {
        const model: MusicModel = {
          id: dit.file,
          name: dit.name,
          provider: ACESTEP_PROVIDER_ID,
          inpaintModes: ["replace", "layer", "extract"],
          supportedTasks: [...supportedTasks]
        };
        if (!local) {
          return model;
        }
        const filesPresent = onDisk.has(dit.file) || (await resolveHubFile(ACESTEP_REPO_ID, dit.file)) !== null;
        const artifactRef = { source: "huggingface" as const, repoId: ACESTEP_REPO_ID, path: dit.file };
        model.adapter = local.binary
          ? { state: "installed", artifactRef, filesPresent }
          : {
              state: "missing_dependency",
              reasonCode: "runtime_package_missing",
              reason: `ace-server is not installed. ${INSTALL_HINT}`,
              artifactRef,
              filesPresent
            };
        return model;
      })
    );
  }

  override textToMusic(params: TextToMusicParams): Promise<EncodedAudioResult> {
    return this.generateTrack("text2music", params, undefined, params.durationSeconds);
  }

  override musicCover(source: Uint8Array, params: MusicCoverParams): Promise<EncodedAudioResult> {
    return this.generateTrack("cover", params, source);
  }

  override musicInpaint(source: Uint8Array, params: MusicInpaintParams): Promise<EncodedAudioResult> {
    const task = params.mode === "layer" ? "lego" : params.mode === "extract" ? "extract" : "repaint";
    return this.generateTrack(task, params, source);
  }

  private async generateTrack(
    task: AceTask,
    params: MusicInpaintParams & Pick<MusicCoverParams, "strength">,
    source?: Uint8Array,
    duration?: number | null
  ): Promise<EncodedAudioResult> {
    const caption = params.prompt?.trim() ?? "";
    if (!caption && (task === "text2music" || task === "repaint")) {
      throw new Error("ACE-Step needs a caption");
    }
    if (task !== "text2music" && !source?.length) {
      throw new Error(`ACE-Step ${task} needs source audio`);
    }
    if ((task === "lego" || task === "extract") && !params.track) {
      throw new Error(`ACE-Step ${task} needs a track role`);
    }
    const backend = this.backend();
    const signal = params.signal;
    signal?.throwIfAborted();
    // Before the first await, so the caller knows the job waits behind an
    // earlier job of this provider (MusicConditioning.onQueued).
    if (ownQueues.has(backend.key)) {
      params.onQueued?.();
    }
    return inOwnQueue(backend.key, signal, async () => {
      params.onRunning?.();
      const synthModel = backend.remote
        ? aceStepDitFor(task, params.model.id)
        : await this.localDit(task, params.model.id);
      const job = new TaskRun(backend, this.pollIntervalMs, signal);
      backend.hold();
      try {
        return await runTask(job, task, params, caption, synthModel, source, duration);
      } finally {
        backend.release();
      }
    });
  }

  /**
   * The install this provider uses for its user's settings: the same lookup
   * as a local launch, without starting anything.
   */
  async resolution(): Promise<AceStepResolution> {
    if (this.remoteUrl) {
      return { remote: true, binary: null, modelsDir: null };
    }
    const install = await this.locateInstall();
    return {
      remote: false,
      binary: (await executable(this.serverPath)) ?? (await executable(install.binary ?? undefined)),
      modelsDir: this.modelsDir ?? install.modelsDir
    };
  }

  /** The backend this provider talks to: the remote server, or the local child. */
  private backend(): Backend {
    if (this.remoteUrl) {
      const baseUrl = remoteBaseUrl(this.remoteUrl);
      return {
        key: `remote:${baseUrl}`,
        remote: true,
        open: async () => ({
          baseUrl,
          alive: () => true,
          waitForExit: async () => false,
          generation: 0,
          pid: undefined
        }),
        logTail: () => "",
        hold: () => undefined,
        release: () => undefined
      };
    }
    const supervisor = this.supervisor;
    let launch: AceServerLaunch | null = null;
    return {
      key: `local:${supervisor.id}`,
      remote: false,
      open: async (signal) => {
        launch ??= await this.localLaunch();
        return supervisor.ensure(launch, signal);
      },
      logTail: () => supervisor.logTail(),
      hold: () => supervisor.hold(),
      release: () => supervisor.release()
    };
  }

  /**
   * The DiT a local job runs, placed in the models folder. `ace-server` reads
   * the folder once at start, so a DiT the model picker downloaded into the
   * Hugging Face cache is linked into the managed folder, and the supervisor
   * restarts the server because the folder's file list changed.
   */
  private async localDit(task: AceTask, requested: string | undefined): Promise<string> {
    const { modelsDir } = await this.resolution();
    if (!modelsDir) {
      return aceStepDitFor(task, requested);
    }
    const onDisk = await ggufFiles(modelsDir);
    const cached = async (file: string): Promise<boolean> =>
      onDisk.has(file) || (await resolveHubFile(ACESTEP_REPO_ID, file)) !== null;
    const preferred = aceStepDitFor(task, requested);
    const dit = (await cached(preferred)) ? preferred : aceStepDitFor(task, requested, onDisk);
    if (onDisk.has(dit)) {
      return dit;
    }
    const hubFile = await resolveHubFile(ACESTEP_REPO_ID, dit);
    const managed = runtimeLocations().aceStepModels;
    if (hubFile && managed && samePath(managed, modelsDir)) {
      await linkModel(hubFile, modelsDir, dit);
      return dit;
    }
    throw new Error(
      `The ACE-Step model ${dit} is not downloaded. Download it from the model picker` +
        (this.modelsDir ? `, or put the file in ${this.modelsDir}.` : ".")
    );
  }

  private async localLaunch(): Promise<AceServerLaunch> {
    const { binary, modelsDir } = await this.resolution();
    if (!binary) {
      throw new Error(`ace-server is not installed. ${INSTALL_HINT}`);
    }
    if (!modelsDir) {
      throw new Error(
        "No ACE-Step models folder. Download the ACE-Step models, or set ACESTEP_MODELS_DIR " +
          "to a folder of ACE-Step GGUF files."
      );
    }
    return { binary, modelsDir, keepLoaded: this.keepLoaded };
  }
}

interface Backend {
  key: string;
  remote: boolean;
  open(signal?: AbortSignal): Promise<AceServerInstance>;
  logTail(): string;
  hold(): void;
  release(): void;
}

/** State of one generation call across its backend jobs. */
class TaskRun {
  /** One resubmit per request (MUSIC-MODE.md 12.3, JB-2 first layer). */
  resubmitsLeft = 1;

  constructor(
    readonly backend: Backend,
    readonly pollIntervalMs: number,
    readonly signal: AbortSignal | undefined
  ) {}
}

async function runTask(
  run: TaskRun,
  task: AceTask,
  params: MusicInpaintParams & Pick<MusicCoverParams, "strength">,
  caption: string,
  synthModel: string,
  source?: Uint8Array,
  duration?: number | null
): Promise<EncodedAudioResult> {
  const baseSeed = resolveSeed(params.seed ?? undefined);
  const options = params.providerOptions;
  const common: AceRequest = {
    task_type: task,
    caption,
    lyrics: params.lyrics ?? "[Instrumental]",
    bpm: params.bpm === undefined ? undefined : Math.round(params.bpm),
    // An empty keyscale lets the language model choose the key (12.2).
    keyscale: params.key?.trim() ?? "",
    timesignature: params.timeSignature === undefined ? undefined : String(Math.trunc(params.timeSignature)),
    seed: baseSeed,
    synth_model: synthModel
  };
  if (typeof options?.lm_model === "string") {
    common.lm_model = options.lm_model;
  }
  if (typeof options?.steps === "number" && Number.isInteger(options.steps) && options.steps > 0) {
    common.inference_steps = options.steps;
  }
  // Fields every request of this task carries, also the ones /lm returns.
  // wav32 is the one output ace-server does not renormalise (MF4).
  const synthFields: AceRequest = {
    task_type: task,
    synth_model: synthModel,
    output_format: "wav32"
  };
  if (common.inference_steps !== undefined) {
    synthFields.inference_steps = common.inference_steps;
  }
  if (task === "lego" || task === "extract") {
    synthFields.track = params.track;
  }
  if (task === "cover" && params.strength != null) {
    synthFields.audio_cover_strength = params.strength;
  }
  // Lego runs over the whole context and the handler cuts the region. With a
  // region, ace-server 07abf07 sets the latent bounds for repaint only
  // (pipeline-synth-ops.cpp:605-618), so the mask and both splices keep the
  // source everywhere and the result is the mix, sample for sample.
  if (task === "repaint") {
    synthFields.repainting_start = params.startSeconds ?? 0;
    synthFields.repainting_end = params.endSeconds ?? -1;
  }
  // The language model skips its metadata pass only when the duration is
  // given too (ARCHITECTURE.md:292-295). Repaint takes the source length.
  // The prompt holds whole seconds (src/prompt.h:252-254) and /synth sizes
  // the output from the codes the model writes for them
  // (pipeline-synth-ops.cpp:318-319), so the window is rounded up: rounded
  // down, the output would end before the window does.
  if (task === "lego" && source) {
    duration = (await probeMedia(source, { signal: run.signal })).durationSec;
  }
  if (duration != null) common.duration = Math.ceil(duration);

  let request: AceRequest = { ...common, ...synthFields };
  if (typeof options?.audio_codes === "string" && options.audio_codes) {
    request.audio_codes = options.audio_codes;
  } else if (task === "text2music" || task === "lego") {
    const lm = await runBackendJob(run, "lm", url => postJson(`${url}/lm`, { ...request, lm_batch_size: 1 }));
    const [item] = parseLmResult(lm.bytes);
    request = { ...item, ...synthFields };
  }
  request.synth_batch_size = 1;
  const result = await runBackendJob(run, "synth", url =>
    source ? postMultipart(`${url}/synth`, [request], source) : postJson(`${url}/synth`, request)
  );
  const parts = synthAudioParts(result.bytes, result.contentType);
  if (parts.length !== 1) throw new Error(`ace-server returned ${parts.length} audio tracks, expected one`);
  return {
    data: parts[0]!,
    mimeType: "audio/wav",
    backend: ACESTEP_BACKEND,
    seed: typeof request.seed === "number" ? request.seed : baseSeed,
    ...(typeof request.audio_codes === "string" && { providerData: { audio_codes: request.audio_codes } })
  };
}

/**
 * A seed the provider knows. A synth result carries no seed, so the provider
 * picks one when the caller gives none, in the range `ace-server` uses
 * (`src/request.h:26-29`).
 */
function resolveSeed(seed: number | undefined): number {
  if (seed !== undefined && Number.isInteger(seed) && seed >= 0) {
    return seed;
  }
  return Math.floor(Math.random() * (UINT32_MAX + 1));
}

interface JobResult {
  bytes: Uint8Array;
  contentType: string;
}

/**
 * Submit one backend job, poll it, and fetch its result. A lost job is
 * resubmitted once, after the local process is started again.
 *
 * `submit` runs without the abort signal: the server queues the job before it
 * answers with the id, so a submission aborted in flight would leave a job
 * nobody can cancel. The id is read first, then the job is cancelled.
 */
async function runBackendJob(
  run: TaskRun,
  kind: "lm" | "synth",
  submit: (baseUrl: string) => Promise<Response>
): Promise<JobResult> {
  for (;;) {
    const server = await run.backend.open(run.signal);
    try {
      return await runOnce(run, server, submit);
    } catch (error) {
      if (!(error instanceof LostJobError)) {
        throw error;
      }
      if (run.resubmitsLeft > 0) {
        run.resubmitsLeft -= 1;
        log.warn("ace-server lost a job, resubmitting it once", { kind, reason: error.message });
        continue;
      }
      const tail = run.backend.logTail();
      throw new Error(
        `ace-server lost the ${kind} job twice (${error.message}).` + (tail ? ` Last log lines:\n${tail}` : ""),
        { cause: error }
      );
    }
  }
}

async function runOnce(
  run: TaskRun,
  server: AceServerInstance,
  submit: (baseUrl: string) => Promise<Response>
): Promise<JobResult> {
  const signal = run.signal;
  const remote = run.backend.remote;
  const id = await whileAlive(run, server, async () => {
    const response = await submit(server.baseUrl);
    // ace-server.cpp:696-697 and 1062-1064: {"id":"<16 hex>"}.
    const body = await jsonBody(response, remote);
    const jobId = isRecord(body) ? body.id : undefined;
    if (typeof jobId !== "string" || !jobId) {
      throw new Error("ace-server answered a submission without a job id");
    }
    return jobId;
  });
  const jobUrl = `${server.baseUrl}/job?id=${encodeURIComponent(id)}`;
  try {
    signal?.throwIfAborted();
    for (;;) {
      const status = await whileAlive(run, server, async () => {
        const response = await aceFetch(jobUrl, { method: "GET" }, signal);
        if (!response.ok && response.status !== 404) {
          throw await httpError(response, remote);
        }
        const state = decodeAceJobStatus(await response.json().catch(() => undefined));
        if (state === "lost") {
          throw new LostJobError(`job ${id} is unknown to ace-server`);
        }
        return state;
      });
      if (status === "done") {
        break;
      }
      if (status === "failed") {
        // A failed job carries no message; the reason is in the server log.
        const tail = run.backend.logTail();
        throw new Error(`ace-server job failed.` + (tail ? ` Last log lines:\n${tail}` : ""));
      }
      if (status === "cancelled") {
        throw new Error("ace-server cancelled the job");
      }
      await sleep(run.pollIntervalMs, signal);
    }
    return await whileAlive(run, server, async () => {
      const response = await aceFetch(`${jobUrl}&result=1`, { method: "GET" }, signal);
      if (response.status === 404) {
        // Evicted between the status poll and the fetch (MAX_JOBS = 32).
        throw new LostJobError(`the result of job ${id} is gone`);
      }
      if (!response.ok) {
        throw await httpError(response, remote);
      }
      return {
        bytes: new Uint8Array(await response.arrayBuffer()),
        contentType: response.headers.get("content-type") ?? ""
      };
    });
  } catch (error) {
    if (signal?.aborted) {
      await cancelJob(server, jobUrl);
    }
    throw error;
  }
}

export type AceJobState = "running" | "done" | "failed" | "cancelled" | "lost";

const JOB_STATES: ReadonlySet<string> = new Set(["running", "done", "failed", "cancelled"]);

/**
 * Decode a `GET /job?id=N` body. ace-server answers `{"status": ...}` with
 * one of four states (ace-server.cpp:375-387, 1828-1831), and
 * `{"error":"Job not found"}` with HTTP 404 for an id it does not hold
 * (ace-server.cpp:1813-1817), which the provider reads as a lost job.
 */
export function decodeAceJobStatus(body: unknown): AceJobState {
  if (isRecord(body)) {
    if (typeof body.status === "string" && JOB_STATES.has(body.status)) {
      return body.status as AceJobState;
    }
    if (body.error === "Job not found") {
      return "lost";
    }
  }
  throw new Error(`ace-server answered GET /job with an unknown body: ${JSON.stringify(body)?.slice(0, 200)}`);
}

/**
 * Run one request against the server. A network failure while the local
 * child exits counts as a lost job, so the caller can restart and resubmit.
 */
async function whileAlive<T>(run: TaskRun, server: AceServerInstance, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    // fetch reports a refused or reset connection as a TypeError. Anything
    // else is an answer from a live server.
    if (!(error instanceof TypeError) || run.signal?.aborted || run.backend.remote) {
      throw error;
    }
    if (!server.alive() || (await server.waitForExit(EXIT_GRACE_MS))) {
      throw new LostJobError("ace-server exited during the job");
    }
    throw error;
  }
}

/**
 * Cancel a backend job (`POST /job?id=N&cancel=1`, ace-server.cpp:1833-1858)
 * and wait until the worker sees the flag, so the next job of this provider
 * does not start behind a job that is still stopping.
 */
async function cancelJob(server: AceServerInstance, jobUrl: string): Promise<void> {
  if (!server.alive()) {
    return;
  }
  const deadline = Date.now() + CANCEL_WAIT_MS;
  try {
    await aceFetch(`${jobUrl}&cancel=1`, { method: "POST" }, AbortSignal.timeout(CANCEL_WAIT_MS));
    while (Date.now() < deadline && server.alive()) {
      const response = await aceFetch(jobUrl, { method: "GET" }, AbortSignal.timeout(CANCEL_WAIT_MS));
      const body = response.ok ? await response.json() : null;
      if (!isRecord(body) || body.status !== "running") {
        return;
      }
      await sleep(100);
    }
  } catch (error) {
    log.warn("Could not cancel the ace-server job", {
      error: error instanceof Error ? error.message : String(error)
    });
  }
}

/** Run `work` after every earlier job of this provider on `key` has finished. */
async function inOwnQueue<T>(
  key: string,
  signal: AbortSignal | undefined,
  work: () => Promise<T>
): Promise<T> {
  const previous = ownQueues.get(key) ?? Promise.resolve();
  let finish!: () => void;
  const mine = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const tail = previous.then(() => mine);
  ownQueues.set(key, tail);
  void tail.then(() => {
    if (ownQueues.get(key) === tail) {
      ownQueues.delete(key);
    }
  });
  try {
    await abortable(previous, signal);
    return await work();
  } finally {
    finish();
  }
}

function aceFetch(url: string, init: RequestInit, signal: AbortSignal | undefined): Promise<Response> {
  // The URL is always the configured or spawned server plus a fixed path, and
  // a redirect is refused (docs/url-egress-inventory.md).
  return fetch(url, { ...init, redirect: "error", signal });
}

function postJson(url: string, body: unknown): Promise<Response> {
  return aceFetch(
    url,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    undefined
  );
}

/**
 * `POST /synth` as multipart/form-data: the request JSON in a `request`
 * field and the source in a file part named `audio` (ace-server.cpp:931-984).
 */
function postMultipart(url: string, requests: AceRequest[], source: Uint8Array): Promise<Response> {
  const form = new FormData();
  form.append("request", JSON.stringify(requests.length === 1 ? requests[0] : requests));
  const copy = new Uint8Array(source.byteLength);
  copy.set(source);
  form.append("audio", new Blob([copy.buffer], { type: "audio/wav" }), "source.wav");
  return aceFetch(url, { method: "POST", body: form }, undefined);
}

/** A JSON body, or the `{"error": ...}` body of a refused request as an Error. */
async function jsonBody(response: Response, remote: boolean): Promise<unknown> {
  if (!response.ok) {
    throw await httpError(response, remote);
  }
  return response.json();
}

/**
 * ace-server.cpp:519-529 answers errors as {"error":"message"}. The local
 * child's message is shown. A remote server's body is only logged: whatever
 * answers at that address chooses it, and it would reach the user verbatim.
 */
async function httpError(response: Response, remote: boolean): Promise<Error> {
  const text = await response.text();
  let message = text.slice(0, 1000);
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed) && typeof parsed.error === "string") {
      message = parsed.error;
    }
  } catch {
    // Not JSON: keep the text.
  }
  if (remote) {
    log.warn("The remote ace-server refused a request", { status: response.status, body: message });
    return new Error(`ace-server HTTP ${response.status}. The server log has the response.`);
  }
  return new Error(`ace-server HTTP ${response.status}: ${message}`);
}

/** The `/lm` result: a JSON array of enriched requests (ace-server.cpp:597-609). */
function parseLmResult(bytes: Uint8Array): AceRequest[] {
  const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(isRecord)) {
    throw new Error("ace-server returned no language model result");
  }
  return parsed;
}

/**
 * The audio parts of a `/synth` result. The body is multipart/mixed with one
 * audio part and one latent part per track (ace-server.cpp:276-302, 884-889).
 * Each audio part must be a 32-bit float WAV (fmt tag 3, audio-io.h:513-539).
 */
export function synthAudioParts(bytes: Uint8Array, contentType: string): Uint8Array[] {
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1];
  if (!boundary) {
    throw new Error(`ace-server synth result is not multipart (${contentType || "no content type"})`);
  }
  const audio: Uint8Array[] = [];
  for (const part of multipartParts(bytes, boundary)) {
    const type = /^content-type:\s*([^\r\n;]+)/im.exec(part.headers)?.[1]?.trim().toLowerCase() ?? "";
    if (!type.startsWith("audio/")) {
      continue;
    }
    if (type !== "audio/wav" || !isFloatWav(part.body)) {
      throw new Error(`ace-server returned ${type} audio, not the 32-bit float WAV that was requested`);
    }
    audio.push(part.body);
  }
  return audio;
}

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, start = 0): number {
  const limit = haystack.length - needle.length;
  for (let i = start; i <= limit; i += 1) {
    let matched = true;
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return i;
  }
  return -1;
}

function decodeLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

function multipartParts(bytes: Uint8Array, boundary: string): Array<{ headers: string; body: Uint8Array }> {
  const enc = new TextEncoder();
  const delimiter = enc.encode(`--${boundary}`);
  const headerSep = enc.encode("\r\n\r\n");
  const nextDelimiter = enc.encode(`\r\n--${boundary}`);
  const parts: Array<{ headers: string; body: Uint8Array }> = [];
  let start = indexOfBytes(bytes, delimiter, 0);
  while (start !== -1) {
    const afterDelimiter = start + delimiter.length;
    if (bytes[afterDelimiter] === 0x2d && bytes[afterDelimiter + 1] === 0x2d) {
      break;
    }
    const headerStart = afterDelimiter + 2;
    const headerEnd = indexOfBytes(bytes, headerSep, headerStart);
    if (headerEnd === -1) {
      break;
    }
    const next = indexOfBytes(bytes, nextDelimiter, headerEnd + 4);
    if (next === -1) {
      break;
    }
    parts.push({
      headers: decodeLatin1(bytes.subarray(headerStart, headerEnd)),
      body: bytes.slice(headerEnd + 4, next)
    });
    start = next + 2;
  }
  return parts;
}

function isFloatWav(bytes: Uint8Array): boolean {
  if (bytes.length < 44) {
    return false;
  }
  const ascii = (offset: number): string => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return ascii(0) === "RIFF" && ascii(8) === "WAVE" && view.getUint16(20, true) === 3 && view.getUint16(34, true) === 32;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The configured remote server's base URL, without a trailing slash. */
function remoteBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`ACESTEP_SERVER_URL is not a URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`ACESTEP_SERVER_URL must be http or https, not ${url.protocol}`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("ACESTEP_SERVER_URL must name a server, with no credentials, query or fragment");
  }
  return url.toString().replace(/\/+$/, "");
}

async function executable(candidate: string | undefined): Promise<string | null> {
  if (!candidate) {
    return null;
  }
  const fs = await importNodeBuiltin<typeof import("node:fs/promises")>("node:fs/promises");
  if (!fs) {
    return null;
  }
  try {
    await fs.access(candidate, fs.constants.X_OK);
    return candidate;
  } catch {
    return null;
  }
}

/**
 * The default install lookup. The binary comes from the install the ACE-Step
 * package makes (this host, then the CLI host), then PATH. The models folder
 * is the managed one when it holds the turbo DiT, then the CLI host's, then
 * the Hugging Face cache folder that holds it. Whether `ace-server --models`
 * accepts a hub snapshot folder is MM0 item 7, so an explicit
 * ACESTEP_MODELS_DIR wins.
 */
export async function defaultAceStepInstall(): Promise<AceStepInstall> {
  const path = await importNodeBuiltin<typeof import("node:path")>("node:path");
  if (!path) {
    return { binary: null, modelsDir: null };
  }
  const hosts = [runtimeLocations()];
  try {
    hosts.push(runtimeLocations({ ...process.env, NODETOOL_HOST: "cli" }));
  } catch {
    // Only the configured location applies.
  }
  const candidates: string[] = [];
  for (const host of hosts) {
    if (host.aceStep) {
      candidates.push(aceServerPath(host.aceStep));
    }
  }
  const exe = process.platform === "win32" ? "ace-server.exe" : "ace-server";
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (dir) {
      candidates.push(path.join(dir, exe));
    }
  }
  let binary: string | null = null;
  for (const candidate of candidates) {
    if ((binary = await executable(candidate))) {
      break;
    }
  }
  for (const host of hosts) {
    if (host.aceStepModels) {
      const status = await aceStepModelStatus(host.aceStepModels, ["ditTurbo"]).catch(() => null);
      if (status && status.missing.length === 0) {
        return { binary, modelsDir: host.aceStepModels };
      }
    }
  }
  const turbo = await resolveHubFile(ACESTEP_REPO_ID, ACESTEP_TURBO_DIT).catch(() => null);
  return { binary, modelsDir: turbo ? path.dirname(turbo) : null };
}

/**
 * Start the local `ace-server` for the provider contract probe. Null when no
 * binary or models folder is installed, so the probe skips.
 */
export async function startAceStepProbeServer(
  env: Record<string, string | undefined> = process.env
): Promise<{ baseUrl: string; stop: () => Promise<void> } | null> {
  const install = await defaultAceStepInstall();
  const binary = (await executable(env.ACESTEP_SERVER_PATH?.trim())) ?? install.binary;
  const modelsDir = env.ACESTEP_MODELS_DIR?.trim() || install.modelsDir;
  if (!binary || !modelsDir) {
    return null;
  }
  const supervisor = new AceServerSupervisor();
  const server = await supervisor.ensure({ binary, modelsDir });
  return { baseUrl: server.baseUrl, stop: () => supervisor.stop() };
}

/** The GGUF file names in a models folder, empty when it cannot be read. */
async function ggufFiles(modelsDir: string): Promise<Set<string>> {
  const fs = await importNodeBuiltin<typeof import("node:fs/promises")>("node:fs/promises");
  if (!fs) {
    return new Set();
  }
  const entries = await fs.readdir(modelsDir).catch(() => [] as string[]);
  return new Set(entries.filter((name) => name.toLowerCase().endsWith(".gguf")));
}

function samePath(a: string, b: string): boolean {
  const trim = (value: string): string => value.replace(/[\\/]+$/, "");
  return trim(a) === trim(b);
}

/**
 * Link a cached model file into the models folder under its plain name, as
 * the ACE-Step model download does. Where links are not allowed the file is copied.
 */
async function linkModel(target: string, modelsDir: string, file: string): Promise<void> {
  const fs = await importNodeBuiltin<typeof import("node:fs/promises")>("node:fs/promises");
  const path = await importNodeBuiltin<typeof import("node:path")>("node:path");
  if (!fs || !path) {
    throw new Error("Linking an ACE-Step model requires Node.js");
  }
  await fs.mkdir(modelsDir, { recursive: true });
  const linkPath = path.join(modelsDir, file);
  await fs.rm(linkPath, { force: true });
  try {
    await fs.symlink(await fs.realpath(target), linkPath);
  } catch {
    await fs.copyFile(target, linkPath);
  }
}
