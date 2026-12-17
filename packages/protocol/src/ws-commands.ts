/**
 * @nodetool-ai/protocol – WebSocket inbound frame schemas
 *
 * `messages.ts` validates the server→client direction (`ProcessingMessage`).
 * This file is the client→server counterpart: the command envelope every
 * `run_job` / `cancel_job` / `stream_input` / … frame arrives in, plus the
 * handful of control frames that aren't wrapped in a `command` envelope
 * (`ping`, `client_tools_manifest`, `tool_result`, `tool_approval_response`,
 * `plan_approval_response`, `secret_request_response`, `renderer_tool_result`).
 *
 * Schemas here are intentionally loose: every field is optional (the
 * per-command handler in `websocket-client-session.ts` still decides what's
 * required and returns its own `{ error }` reply for missing fields — that
 * behavior predates this file and must not change), and `.passthrough()` is
 * used everywhere so an extra/forward-compatible field never fails
 * validation. What these schemas catch is *wrong shape*: a `string` where
 * the wire contract needs an `object`, a `graph` with `nodes`/`edges` that
 * aren't arrays, a `command` that isn't one of the known literals — the
 * "near-valid frame" class from the malformed-protocol journey, not
 * ordinary missing-optional-field traffic.
 */

import { z } from "zod";
import { storedRunTraceUpdateSchema } from "./run-trace.js";
import { musicKey, musicRole, musicTask } from "./api-schemas/timeline.js";

// ---------------------------------------------------------------------------
// Command envelope
// ---------------------------------------------------------------------------

/**
 * Every command a client may send. The runtime tuple is the single
 * declaration: `UnifiedCommandType` below is derived from it, so the type and
 * the Zod enum cannot drift.
 */
export const UNIFIED_COMMAND_TYPES = [
  "run_job",
  "reconnect_job",
  "cancel_job",
  "update_node_properties",
  "get_status",
  "set_mode",
  "set_local_paths",
  "watch_run_trace",
  "set_permission_mode",
  "set_open_project",
  "clear_models",
  "stream_input",
  "end_input_stream",
  "chat_message",
  "resume_chat",
  "list_chat_turns",
  "inference",
  "stop",
  "list_workflows",
  "get_workflow",
  "list_assets",
  "get_asset",
  "list_nodes",
  "get_node",
  "generate_media",
  "generate_text",
  "transcribe_audio",
  "acestep_setup_status",
  "acestep_install",
  "acestep_download_models",
  "acestep_setup_cancel"
] as const;

export type UnifiedCommandType = (typeof UNIFIED_COMMAND_TYPES)[number];

export const unifiedCommandTypeSchema = z.enum(UNIFIED_COMMAND_TYPES);

/** Loose passthrough record — used for commands whose `data` payload is
 * validated further downstream (tRPC procedures) or isn't safety-critical
 * enough to warrant its own schema here. */
const looseDataSchema = z.record(z.string(), z.unknown());

const runJobGraphSchema = z
  .object({
    nodes: z.array(z.record(z.string(), z.unknown())),
    edges: z.array(z.record(z.string(), z.unknown()))
  })
  .passthrough();

export const runJobDataSchema = z
  .object({
    job_id: z.string().nullable().optional(),
    workflow_id: z.string().optional(),
    concurrent: z.boolean().optional(),
    user_id: z.string().optional(),
    auth_token: z.string().optional(),
    job_name: z.string().nullable().optional(),
    params: z.record(z.string(), z.unknown()).nullable().optional(),
    // MessagePack clients commonly encode an absent optional object as nil
    // instead of omitting its map key. Treat nil like absence for workflow
    // runs, where workflow_id supplies the graph.
    graph: runJobGraphSchema.nullable().optional(),
    explicit_types: z.boolean().optional(),
    require_terminal_result: z.boolean().optional(),
    execution_options: z
      .object({
        persistence: z.enum(["job", "session"]).optional(),
        event_detail: z.enum(["full", "outputs", "terminal"]).optional(),
        asset_persistence: z.enum(["auto", "temporary"]).optional()
      })
      .passthrough()
      .nullable()
      .optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
    application_id: z.string().nullable().optional(),
    app_run_id: z.string().optional(),
    traceparent: z.string().optional(),
    instance_id: z.string().optional(),
    application_version: z.number().nullable().optional(),
    operation_id: z.string().nullable().optional()
  })
  .passthrough();

export const jobIdDataSchema = z
  .object({
    job_id: z.string().optional(),
    workflow_id: z.string().optional()
  })
  .passthrough();

export const streamInputDataSchema = z
  .object({
    job_id: z.string().optional(),
    input: z.string().optional(),
    value: z.unknown().optional(),
    handle: z.string().optional()
  })
  .passthrough();

export const endInputStreamDataSchema = z
  .object({
    job_id: z.string().optional(),
    input: z.string().optional(),
    handle: z.string().optional()
  })
  .passthrough();

export const updateNodePropertiesDataSchema = z
  .object({
    job_id: z.string().optional(),
    node_id: z.string().optional(),
    properties: z.record(z.string(), z.unknown()).optional()
  })
  .passthrough();

export const getStatusDataSchema = z
  .object({
    job_id: z.string().optional()
  })
  .passthrough();

export const setModeDataSchema = z
  .object({
    mode: z.enum(["binary", "text"]).optional()
  })
  .passthrough();

export const chatMessageDataSchema = z
  .object({
    thread_id: z.string().optional()
  })
  .passthrough();

export const resumeChatDataSchema = z
  .object({
    thread_id: z.string().optional(),
    /**
     * Highest `chat_seq` the client has already received for this thread.
     * `0` (or omitted) declares a fresh client with no frame state — a page
     * that just reloaded. The server then replays only what persisted
     * history cannot provide (frames after the turn's last `message` frame)
     * and flags `replay_incomplete` so the client reconciles over REST.
     */
    last_seq: z.number().optional()
  })
  .passthrough();

export const reconnectJobDataSchema = z
  .object({
    job_id: z.string().optional(),
    workflow_id: z.string().optional(),
    /** Highest `job_seq` the client has already received for this job. */
    last_seq: z.number().optional()
  })
  .passthrough();

export const stopDataSchema = z
  .object({
    job_id: z.string().optional(),
    thread_id: z.string().optional()
  })
  .passthrough();

/** Frames per second of every music position and window (MUSIC-MODE.md MD8). */
export const MUSIC_SAMPLE_RATE = 48000;
/** Shortest and longest window a music request may ask for, in seconds. */
export const MUSIC_MIN_WINDOW_SECONDS = 10;
export const MUSIC_MAX_WINDOW_SECONDS = 600;

const musicFrameRange = z.object({
  start_frame: z.number().int().min(0),
  end_frame: z.number().int().min(0)
});

/**
 * A Generate segment. `index` is the segment's position in the Generate that
 * first produced it, for a replay that renders one segment again; without it
 * the segment's position in this request applies. The take's target is the
 * clip range: the segment moved back by `index` segment lengths.
 */
const musicSegment = musicFrameRange.extend({
  index: z.number().int().min(0).optional()
});

const inWindow = (r: { start_frame: number; end_frame: number }, frames: number): boolean =>
  r.start_frame < r.end_frame && r.end_frame <= frames;

/**
 * The `music` object of a `generate_media` request with `mode: "music"`
 * (MUSIC-MODE.md section 10). Every frame value counts 48 kHz frames inside
 * the request window, except `splice`, which counts frames in the parent
 * asset. The handler validates shape and bounds and does not recompute the plan.
 */
export const musicGenerationRequestSchema = z
  .object({
    task: musicTask,
    bpm: z.number().int().min(30).max(300),
    key: musicKey.optional(),
    beats_per_bar: z.union([z.literal(2), z.literal(3), z.literal(4), z.literal(6)]),
    beat_unit: z.union([z.literal(4), z.literal(8)]),
    candidates: z.number().int().min(1).max(4),
    seed: z.number().int().optional(),
    provider_options: z.record(z.string(), z.unknown()).optional(),
    request_frames: z
      .number()
      .int()
      .min(MUSIC_MIN_WINDOW_SECONDS * MUSIC_SAMPLE_RATE)
      .max(MUSIC_MAX_WINDOW_SECONDS * MUSIC_SAMPLE_RATE),
    /** Position of the first beat inside the window. Generate only. */
    beat_phase_frames: z.number().int().min(0).optional(),
    /** Target segments inside the window. Generate only. */
    segments: z.array(musicSegment).min(1).optional(),
    /** Measure and correct the grid offset. Generate only. */
    align: z.boolean().optional(),
    /** Asset id of the context bounce. Regenerate and Add instrument. */
    context_asset_id: z.string().min(1).optional(),
    /** The region inside the window. Regenerate and Add instrument. */
    region: musicFrameRange.optional(),
    /** Where the region sits in the parent asset. Regenerate only. */
    splice: z
      .object({
        parent_asset_id: z.string().min(1),
        start_frame: z.number().int().min(0),
        end_frame: z.number().int().min(0)
      })
      .optional(),
    /** The stem to add. Add instrument only. */
    track_role: musicRole.optional(),
    /** Timeline position of the window start, recorded on each take. */
    window_start_frame: z.number().int().min(0).optional()
  })
  .superRefine((m, ctx) => {
    const issue = (message: string, path: string[]): void => {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message, path });
    };
    if (m.task === "text2music") {
      if (!m.segments) {
        issue("text2music needs segments", ["segments"]);
      } else {
        m.segments.forEach((seg, i) => {
          if (!inWindow(seg, m.request_frames)) {
            issue("segment lies outside the window", ["segments", String(i)]);
          } else if (
            (m.window_start_frame ?? 0) + seg.start_frame <
            (seg.index ?? i) * (seg.end_frame - seg.start_frame)
          ) {
            // The take's target would start before the timeline does.
            issue("segment index places the clip before frame 0", ["segments", String(i), "index"]);
          }
        });
      }
      if (m.context_asset_id || m.region || m.splice) {
        issue("text2music takes no context, region or splice", ["task"]);
      }
      return;
    }
    if (!m.context_asset_id) {
      issue(`${m.task} needs context_asset_id`, ["context_asset_id"]);
    }
    if (!m.region) {
      issue(`${m.task} needs a region`, ["region"]);
    } else if (!inWindow(m.region, m.request_frames)) {
      issue("region lies outside the window", ["region"]);
    }
    if (m.segments) {
      issue(`${m.task} takes no segments`, ["segments"]);
    }
    if (m.task === "repaint") {
      if (!m.splice) {
        issue("repaint needs a splice parent", ["splice"]);
      } else if (
        m.region &&
        m.splice.end_frame - m.splice.start_frame !== m.region.end_frame - m.region.start_frame
      ) {
        // The splice names the selected bars inside the parent asset. Only
        // they are replaced, so audio outside the selection stays identical.
        issue("splice span must equal the region length", ["splice"]);
      }
      if (m.track_role) {
        issue("repaint takes no track_role", ["track_role"]);
      }
    }
    if (m.task === "lego") {
      if (!m.track_role) {
        issue("lego needs track_role", ["track_role"]);
      }
      if (m.splice) {
        issue("lego takes no splice", ["splice"]);
      }
    }
  });
export type MusicGenerationRequest = z.infer<typeof musicGenerationRequestSchema>;

export const generateMediaDataSchema = z
  .object({
    /**
     * "image" = text-to-image; "image_edit" = image-to-image;
     * "inpaint" = image-to-image confined to `mask_asset_id`;
     * "upscale" = enlarge `source_asset_id` by `scale`;
     * "outpaint" = extend `source_asset_id` by `padding` or to `aspect_ratio`;
     * "video" = text-to-video; "audio" = text-to-speech.
     * "audio_to_video" = animate source image with audio_asset_id.
     */
    mode: z
      .enum([
        "image",
        "image_edit",
        "inpaint",
        "upscale",
        "outpaint",
        "video",
        "audio_to_video",
        "video_edit",
        "video_extend",
        "audio",
        "music"
      ])
      .optional(),
    provider: z.string().optional(),
    model: z.string().optional(),
    prompt: z.string().optional(),
    preset_ids: z.array(z.string().min(1)).max(3).optional(),
    capability: z.literal("reference_to_video").optional(),
    reference_asset_ids: z.array(z.string().trim().min(1)).optional(),
    entity_ids: z.array(z.string().trim().min(1)).optional(),
    /**
     * Ordered, owned assets with distinct image-reference and video-reference
     * roles. "image_edit" sends them to the model after `source_asset_id`.
     */
    reference_images: z
      .array(
        z.object({
          type: z.literal("image").optional(),
          asset_id: z.string().nullable().optional(),
          uri: z.string().optional()
        })
      )
      .optional(),
    reference_videos: z
      .array(
        z.object({
          type: z.literal("video").optional(),
          asset_id: z.string().nullable().optional(),
          uri: z.string().optional()
        })
      )
      .optional(),
    use_reference_video_audio: z.boolean().optional(),
    /**
     * Required for "image_edit", "inpaint", "upscale" and "outpaint". Bytes
     * are loaded server-side.
     */
    source_asset_id: z.string().optional(),
    /** Owned speech asset driving audio_to_video. */
    audio_asset_id: z.string().optional(),
    /** Recorded in prediction params. Real-person references require consent. */
    person_consent: z.object({ real_person: z.boolean(), confirmed: z.boolean() }).optional(),
    timeline_context: z.object({
      sequence_id: z.string().min(1),
      source_clip_id: z.string().min(1).optional(),
      target_clip_id: z.string().min(1).optional()
    }).optional(),
    source_context: z
      .object({
        sequence_id: z.string(),
        clip_id: z.string(),
        source_asset_id: z.string(),
        source_take_id: z.string().optional(),
        source_start_ms: z.number(),
        source_end_ms: z.number(),
        timeline_start_ms: z.number(),
        timeline_duration_ms: z.number(),
        speed_multiplier: z.number()
      })
      .optional(),
    /** The region to repaint, for "inpaint". */
    mask_asset_id: z.string().optional(),
    /** Magnification for "upscale", e.g. 2 or 4. */
    scale: z.number().optional(),
    /** Source pixels to add on each side, for "outpaint". */
    padding: z
      .object({
        left: z.number().optional(),
        right: z.number().optional(),
        top: z.number().optional(),
        bottom: z.number().optional()
      })
      .optional(),
    width: z.number().optional(),
    height: z.number().optional(),
    aspect_ratio: z.string().optional(),
    resolution: z.string().optional(),
    strength: z.number().optional(),
    /** Added source seconds for video_extend, total requested seconds otherwise. */
    duration: z.number().optional(),
    extension_mode: z.enum(["start", "end"]).optional(),
    num_inference_steps: z.number().optional(),
    /**
     * Sampling seed. Two image requests alike but for this one are a set of
     * variations rather than unrelated pictures; providers that take no seed
     * ignore it.
     */
    seed: z.number().optional(),
    /** Number of variations to request (1..8, clamped server-side). */
    variations: z.number().optional(),
    /** TTS voice id, when mode === "audio". */
    voice: z.string().optional(),
    /** Playback rate for TTS, when mode === "audio". */
    speed: z.number().optional(),
    /** Requested audio container ("mp3", "wav", "flac", "ogg", "aac", "pcm"). */
    audio_format: z.string().optional(),
    /**
     * Music mode operation, with `mode: "music"`. Without it a music request
     * runs the plain text-to-music path.
     */
    music: musicGenerationRequestSchema.optional()
  })
  .passthrough();

/**
 * Request payload for the `generate_media` RPC. Drives the sketch editor's
 * direct-generation layers (text-to-image, image-to-image, inpaint) and the
 * timeline's direct-gen clips (text-to-video, text-to-audio) — bypasses the
 * chat path so no thread/Message row is created. Returns
 * `{ asset_ids: string[] }` (`GenerateMediaResponse` in `messages.ts`).
 *
 * Derived from the schema rather than restated: the hand-written twin that
 * used to live in `messages.ts` had missed `inpaint`, `mask_asset_id`,
 * `aspect_ratio` and `resolution`, all four of which `handleCommand` reads.
 */
export type GenerateMediaRequest = z.infer<typeof generateMediaDataSchema>;

export const transcribeAudioDataSchema = z
  .object({
    provider: z.string().optional(),
    model: z.string().optional(),
    asset_id: z.string().optional(),
    language: z.string().optional()
  })
  .passthrough();

/**
 * Per-command `data` schema lookup.
 *
 * Deliberately minimal: `handleCommand` already does its own `typeof`-guarded
 * extraction for almost every field and replies with a friendly
 * `{ error: "<field> is required" }` / `{ error: "<field> must be an object" }`
 * for anything mistyped — that behavior predates this file and this schema
 * layer must not shadow it with a differently-shaped `invalid_command`
 * rejection for input `handleCommand` already handles gracefully. Only
 * `run_job` gets a real schema here: its `graph` payload is handed to
 * `normalizeGraph`/`Graph.loadFromDict` with no `typeof` guard first, so a
 * wrong-shaped `graph` (a string, `nodes`/`edges` that aren't arrays, …) is
 * the "near-valid frame" case worth rejecting before it reaches hydration.
 * Every other command falls back to `looseDataSchema` (any object), which
 * only catches `data` not being an object at all — everything else is left
 * to `handleCommand`.
 */
/**
 * One message in a `generate_text` request. Role stays a bare string — the
 * runner maps anything it does not know onto "user" rather than rejecting the
 * frame, which is the loose-schema convention this file follows.
 *
 * Content is a string or the content blocks a chat turn uses, so a caller can
 * hand the model a picture to look at: the storyboard's "Add your own style"
 * sends reference images this way. The block shape stays loose here — the
 * providers own what they accept.
 */
const generateTextMessageSchema = z
  .object({
    role: z.string(),
    content: z.union([
      z.string(),
      z.array(z.object({ type: z.string() }).passthrough())
    ])
  })
  .passthrough();

/**
 * `generate_text` gets a real schema for the same reason `run_job` does: its
 * `schema` payload becomes a tool's `inputSchema` and its `messages` are
 * mapped without a shape guard first, so a string where an object belongs, or
 * a `messages` that is not an array, is worth rejecting before it reaches the
 * provider. What is required is still `handleCommand`'s call.
 */
export const generateTextDataSchema = z
  .object({
    provider: z.string().optional(),
    model: z.string().optional(),
    prompt: z.string().optional(),
    system: z.string().optional(),
    messages: z.array(generateTextMessageSchema).optional(),
    max_tokens: z.number().int().positive().optional(),
    schema: z.record(z.string(), z.unknown()).optional(),
    schema_name: z.string().optional(),
    schema_description: z.string().optional()
  })
  .passthrough();

/**
 * Request payload for the `generate_text` RPC — one LLM call, no thread, no
 * workflow, no job row. The text twin of `GenerateMediaRequest`, and how a
 * surface that needs a model to write or decide something reaches one without
 * authoring a graph to hold a single node.
 *
 * With `schema` set the call becomes structured output: the model is forced
 * to answer through one tool whose input schema is that shape, and the
 * response carries the parsed object in `data`. Without it the response
 * carries `text`.
 *
 * Unlike the `inference` command this does not stream — the caller wants the
 * finished answer, correlated to its `request_id`.
 */
export type GenerateTextRequest = z.infer<typeof generateTextDataSchema>;

// ---------------------------------------------------------------------------
// ACE-Step setup (music mode first run)
// ---------------------------------------------------------------------------

/** The model sets the setup commands download (MUSIC-MODE.md section 12.4). */
export const ACESTEP_MODEL_SETS = ["first_run", "add_instrument"] as const;
export const aceStepModelSetSchema = z.enum(ACESTEP_MODEL_SETS);
export type AceStepModelSet = z.infer<typeof aceStepModelSetSchema>;

/** Roles of the ACE-Step model files, as `@nodetool-ai/config` names them. */
export const aceStepModelRoleSchema = z.enum([
  "textEncoder",
  "languageModel",
  "ditTurbo",
  "vae",
  "ditBase"
]);

/**
 * `acestep_download_models` data. `set` names the roles: `first_run` is the
 * text encoder, language model, turbo DiT and VAE, `add_instrument` is the
 * base DiT.
 */
export const aceStepDownloadModelsDataSchema = z
  .object({ set: aceStepModelSetSchema })
  .passthrough();

/**
 * Why the binary cannot be installed on this host. `unsupported-platform`:
 * NodeTool builds ace-server for Apple silicon only. `digest-unset`: no build
 * has published the archive digest yet, so the installer refuses.
 * `no-install-dir`: the host has no install directory (a hosted server).
 */
export const aceStepInstallBlockSchema = z.enum([
  "unsupported-platform",
  "digest-unset",
  "no-install-dir"
]);

export const aceStepModelSetStatusSchema = z
  .object({
    present: z.array(aceStepModelRoleSchema),
    missing: z.array(aceStepModelRoleSchema),
    /** Size of everything in the set, and of the files still missing. */
    approx_bytes: z.number(),
    missing_bytes: z.number()
  })
  .passthrough();

/** The running or last finished setup operation. Progress is cumulative. */
export const aceStepSetupOperationSchema = z
  .object({
    id: z.string(),
    kind: z.enum(["install", "models"]),
    /** Set for `models`. */
    set: aceStepModelSetSchema.nullable(),
    state: z.enum(["running", "done", "failed", "cancelled"]),
    /** Human label of the current step, for example "Downloading acestep-v15-turbo-Q8_0.gguf". */
    stage: z.string(),
    /** 0 to 100, or null when the total is unknown. */
    percent: z.number().nullable(),
    downloaded_bytes: z.number(),
    total_bytes: z.number(),
    file: z.string().nullable(),
    file_index: z.number(),
    file_count: z.number(),
    error: z.string().nullable(),
    /** Set when an install failed: `AceStepInstallErrorCode`. */
    error_code: z.string().nullable()
  })
  .passthrough();
export type AceStepSetupOperation = z.infer<typeof aceStepSetupOperationSchema>;

export const aceStepSetupStatusSchema = z
  .object({
    /** `ACESTEP_SERVER_URL` is set: a remote ace-server serves requests and nothing needs installing. */
    remote: z.boolean(),
    binary: z
      .object({
        installed: z.boolean(),
        /** The acestep.cpp commit on disk. */
        version: z.string().nullable(),
        blocked: aceStepInstallBlockSchema.nullable(),
        /** Words for the user when `blocked` is set. */
        message: z.string().nullable()
      })
      .passthrough(),
    models: z
      .object({
        present_files: z.array(z.string()),
        first_run: aceStepModelSetStatusSchema,
        add_instrument: aceStepModelSetStatusSchema,
        /** False when the host has no models directory, so no download can start. */
        available: z.boolean()
      })
      .passthrough(),
    operation: aceStepSetupOperationSchema.nullable()
  })
  .passthrough();
export type AceStepSetupStatus = z.infer<typeof aceStepSetupStatusSchema>;

/** Why a setup command was not accepted. */
export const aceStepSetupRefusalSchema = z.enum([
  "busy",
  "not_admin",
  "blocked",
  "no_models_dir",
  "nothing_running"
]);

/** The `result` of every `acestep_*` command's `rpc_response`. */
export const aceStepSetupResultSchema = z
  .object({
    accepted: z.boolean(),
    reason: aceStepSetupRefusalSchema.nullable(),
    status: aceStepSetupStatusSchema
  })
  .passthrough();
export type AceStepSetupResult = z.infer<typeof aceStepSetupResultSchema>;

/**
 * Pushed to the connection that started an operation each time its progress
 * changes, and once when it ends. Other connections poll `acestep_setup_status`.
 */
export const aceStepSetupProgressMessageOutSchema = z
  .object({
    type: z.literal("acestep_setup_progress"),
    operation: aceStepSetupOperationSchema
  })
  .passthrough();

export const commandDataSchemas = {
  run_job: runJobDataSchema,
  reconnect_job: reconnectJobDataSchema,
  cancel_job: looseDataSchema,
  update_node_properties: looseDataSchema,
  get_status: looseDataSchema,
  set_mode: looseDataSchema,
  set_local_paths: looseDataSchema,
  watch_run_trace: looseDataSchema,
  set_permission_mode: looseDataSchema,
  set_open_project: looseDataSchema,
  clear_models: looseDataSchema,
  stream_input: looseDataSchema,
  end_input_stream: looseDataSchema,
  chat_message: looseDataSchema,
  resume_chat: resumeChatDataSchema,
  list_chat_turns: looseDataSchema,
  inference: looseDataSchema,
  stop: looseDataSchema,
  list_workflows: looseDataSchema,
  get_workflow: looseDataSchema,
  list_assets: looseDataSchema,
  get_asset: looseDataSchema,
  list_nodes: looseDataSchema,
  get_node: looseDataSchema,
  generate_media: looseDataSchema,
  generate_text: generateTextDataSchema,
  transcribe_audio: looseDataSchema,
  acestep_setup_status: looseDataSchema,
  acestep_install: looseDataSchema,
  acestep_download_models: aceStepDownloadModelsDataSchema,
  acestep_setup_cancel: looseDataSchema
} satisfies Record<UnifiedCommandType, z.ZodTypeAny>;

/**
 * The envelope every streaming/RPC command frame arrives in. `data` defaults
 * to `{}` (mirrors `command.data ?? {}` in `handleCommand`) and is loose here
 * — the per-command schema in `commandDataSchemas` validates its contents.
 *
 * `command` is deliberately `z.string()`, not the closed `unifiedCommandTypeSchema`
 * enum: an unrecognized command is not a malformed frame, it's a request for a
 * command this server build doesn't have — `handleCommand`'s `switch` already
 * replies `{ error: "Unknown command" }` for that, and this schema must not
 * pre-empt it (doing so would turn a graceful "unknown command" reply into an
 * envelope-rejection with a different shape for the same input).
 */
export const webSocketCommandEnvelopeSchema = z
  .object({
    command: z.string().min(1),
    data: looseDataSchema.optional(),
    // Non-RPC MessagePack clients may encode the unused optional key as nil.
    request_id: z.string().nullable().optional()
  })
  .passthrough();

export type WebSocketCommandEnvelopeShape = z.infer<
  typeof webSocketCommandEnvelopeSchema
>;

// ---------------------------------------------------------------------------
// Control frames (no `command` envelope)
// ---------------------------------------------------------------------------

export const pingMessageInSchema = z
  .object({
    type: z.literal("ping"),
    ts: z.number().optional()
  })
  .passthrough();

export const pongMessageInSchema = z
  .object({
    type: z.literal("pong"),
    ts: z.number().optional()
  })
  .passthrough();

export const clientToolManifestMessageInSchema = z
  .object({
    type: z.literal("client_tools_manifest"),
    tools: z.array(z.unknown()).optional()
  })
  .passthrough();

export const toolResultMessageInSchema = z
  .object({
    type: z.literal("tool_result"),
    tool_call_id: z.string().optional()
  })
  .passthrough();

/** Result of a server/MCP request to execute a frontend tool in this renderer. */
export const rendererToolResultMessageInSchema = z.discriminatedUnion("ok", [
  z
    .object({
      type: z.literal("renderer_tool_result"),
      renderer_id: z.string().min(1),
      tool_call_id: z.string().min(1),
      ok: z.literal(true),
      result: z.unknown().optional(),
      error: z.never().optional(),
      elapsed_ms: z.number().nonnegative().optional()
    })
    .passthrough(),
  z
    .object({
      type: z.literal("renderer_tool_result"),
      renderer_id: z.string().min(1),
      tool_call_id: z.string().min(1),
      ok: z.literal(false),
      result: z.never().optional(),
      error: z.string().min(1),
      elapsed_ms: z.number().nonnegative().optional()
    })
    .passthrough()
]);

export const toolApprovalResponseMessageInSchema = z
  .object({
    type: z.literal("tool_approval_response"),
    approval_id: z.string().optional()
  })
  .passthrough();

export const planApprovalResponseMessageInSchema = z
  .object({
    type: z.literal("plan_approval_response"),
    approval_id: z.string().optional()
  })
  .passthrough();

/**
 * The client's answer to a `secret_request` frame — the bespoke dialog the
 * `request_secret` capability opens when sandboxed code needs a credential the
 * install does not hold.
 *
 * `saved` means the user typed a value and the dialog wrote it through
 * `settings.secrets.upsert`; `declined` means they closed it. **The value is
 * never in this frame.** It travels browser → tRPC → secret store, so the run
 * that asked learns only that a secret now exists, and reads it — if at all —
 * back through `nodetool.secrets.get` under its own declared scope.
 */
export const secretRequestResponseMessageInSchema = z
  .object({
    type: z.literal("secret_request_response"),
    approval_id: z.string().optional(),
    status: z.enum(["saved", "declined"]).optional()
  })
  .passthrough();

/** Every known control-frame `type`, keyed for lookup by the WS runner. */
export const controlMessageInSchemas = {
  ping: pingMessageInSchema,
  pong: pongMessageInSchema,
  client_tools_manifest: clientToolManifestMessageInSchema,
  tool_result: toolResultMessageInSchema,
  renderer_tool_result: rendererToolResultMessageInSchema,
  tool_approval_response: toolApprovalResponseMessageInSchema,
  plan_approval_response: planApprovalResponseMessageInSchema,
  secret_request_response: secretRequestResponseMessageInSchema
} as const;

export type ControlMessageInType = keyof typeof controlMessageInSchemas;

// ---------------------------------------------------------------------------
// Outbound-only server→client frames
// ---------------------------------------------------------------------------
//
// `processingMessageSchemas` (messages.ts) already covers every
// `ProcessingMessage` variant. These are the remaining `WebSocketServerMessage`
// shapes that carry a recognizable `type` but aren't part of that union —
// `pong`, `rpc_response`, `system_stats`, `resource_change`. Together with
// `processingMessageSchemas` they back the outbound validation gate in
// `websocket-client-session.ts` (`NODETOOL_VALIDATE_OUTBOUND_WS`). A frame
// whose `type` matches neither map is intentionally left unvalidated — the
// runner also sends ad hoc, type-less reply objects
// (`{ error: "invalid_command", details }`, `{ message: "Job started" }`,
// …) that were never meant to conform to a schema.

export const rpcErrorPayloadOutSchema = z
  .object({
    code: z.string(),
    message: z.string(),
    retryable: z.boolean(),
    apiCode: z.string().nullable().optional(),
    // MsgPack encodes an absent trpcCode as null, so accept both.
    trpcCode: z.string().nullable().optional()
  })
  .passthrough();

export const rpcResponseMessageOutSchema = z
  .object({
    type: z.literal("rpc_response"),
    request_id: z.string(),
    command: z.string(),
    result: z.unknown().optional(),
    error: rpcErrorPayloadOutSchema.optional()
  })
  .passthrough();

export const pongMessageOutSchema = z
  .object({
    type: z.literal("pong"),
    ts: z.number()
  })
  .passthrough();

export const systemStatsMessageOutSchema = z
  .object({
    type: z.literal("system_stats"),
    stats: z.record(z.string(), z.unknown())
  })
  .passthrough();

/** One per-merge-unit edit a document write was made with (`DocumentOp`). */
export const documentOpOutSchema = z
  .object({
    tool: z.string(),
    input: z.unknown()
  })
  .passthrough();

export const runTraceMessageOutSchema = storedRunTraceUpdateSchema.extend({
  type: z.literal("run_trace"),
  resnapshot_required: z.boolean().optional()
});

/** A local model loading inside a run (`ModelLoadUpdate` in runtime). */
export const modelLoadProgressMessageOutSchema = z
  .object({
    type: z.literal("model_load_progress"),
    repo_id: z.string(),
    runtime: z.string(),
    phase: z.enum(["downloading", "loading", "ready", "error"]),
    loaded_bytes: z.number(),
    total_bytes: z.number(),
    error: z.string().optional()
  })
  .passthrough();
export type ModelLoadProgressMessage = z.infer<
  typeof modelLoadProgressMessageOutSchema
>;

export const resourceChangeMessageOutSchema = z
  .object({
    type: z.literal("resource_change"),
    event: z.enum(["created", "updated", "deleted"]),
    resource_type: z.string(),
    resource: z.record(z.string(), z.unknown()),
    /**
     * The ops the write was made with, when the writer attached them
     * (`meta.ops` on the model write). A change without ops — another tab's
     * autosave, a CLI restore — is a whole-document replacement to editors.
     */
    ops: z.array(documentOpOutSchema).optional(),
    /**
     * The editing instance that made this write, without its user. Absent
     * for a write no editor made, also when the row names a writer of its
     * last content write.
     */
    writer_instance: z.string().optional(),
    /** The schema version the stored document has, when its kind has one. */
    schema_version: z.number().int().optional()
  })
  .passthrough();

export const rendererRegisteredMessageOutSchema = z
  .object({
    type: z.literal("renderer_registered"),
    renderer_id: z.string().min(1)
  })
  .passthrough();

/** Server request to execute a frontend tool without a chat thread. */
export const rendererToolCallMessageOutSchema = z
  .object({
    type: z.literal("renderer_tool_call"),
    renderer_id: z.string().min(1),
    tool_call_id: z.string().min(1),
    name: z.string().min(1),
    args: z.unknown()
  })
  .passthrough();

/**
 * Reply to a `resume_chat` command. Sent before any replayed frames.
 *
 * `status` reports what the server holds for the thread's latest turn:
 * `"running"` (turn still executing; replay is followed by live frames),
 * `"finished"` (turn completed while the client was away; replay is the
 * whole tail), or `"unknown"` (nothing to replay — either no turn ran, or
 * the retention window elapsed; the client should refetch thread history).
 * `replay_incomplete` is true when the requested `last_seq` predates what
 * the bounded buffer still holds.
 */
export const chatResumedMessageOutSchema = z
  .object({
    type: z.literal("chat_resumed"),
    thread_id: z.string(),
    status: z.enum(["running", "finished", "unknown"]),
    last_seq: z.number(),
    replay_count: z.number(),
    replay_incomplete: z.boolean()
  })
  .passthrough();

/**
 * Reply to a `list_chat_turns` command, one frame per chat turn still
 * running for the requesting user. A client that starts with no local state
 * (a fresh page after a reload) sends `list_chat_turns` to discover threads
 * whose agent turn survived on the server, then reattaches each with
 * `resume_chat`. Routed by `thread_id` like every other chat frame.
 */
export const chatTurnActiveMessageOutSchema = z
  .object({
    type: z.literal("chat_turn_active"),
    thread_id: z.string(),
    status: z.literal("running"),
    last_seq: z.number()
  })
  .passthrough();

/**
 * Reply to a `reconnect_job` command. Sent before any
 * replayed frames.
 *
 * `status` reports what the server holds for the job: `"running"` (the run
 * is still executing on some connection's runner; replay is followed by live
 * frames) or `"finished"` (the run ended while the client was away; replay
 * is the whole tail). `"unknown"` is declared for parity with
 * `chat_resumed` but is never sent today: with no replayable session the
 * server answers `reconnect_job` with a plain `job_update` carrying the
 * persisted row's outcome instead of this header.
 *
 * `replay_incomplete` is true when the requested `last_seq` predates what the
 * bounded buffer still holds.
 */
export const jobResumedMessageOutSchema = z
  .object({
    type: z.literal("job_resumed"),
    job_id: z.string(),
    workflow_id: z.string().nullable().optional(),
    status: z.enum(["running", "finished", "unknown"]),
    last_seq: z.number(),
    replay_count: z.number(),
    replay_incomplete: z.boolean()
  })
  .passthrough();

export const documentProposalMessageOutSchema = z
  .object({
    type: z.literal("document_proposal"),
    proposal_id: z.string(),
    asset_id: z.string(),
    thread_id: z.string(),
    turn_id: z.string(),
    base_content: z.string(),
    proposed_content: z.string()
  })
  .passthrough();

/** Non-`ProcessingMessage` outbound frame schemas, keyed by `type`. */
export const outboundControlMessageSchemas = {
  pong: pongMessageOutSchema,
  rpc_response: rpcResponseMessageOutSchema,
  system_stats: systemStatsMessageOutSchema,
  resource_change: resourceChangeMessageOutSchema,
  resource_resync: z.object({ type: z.literal("resource_resync") }),
  model_load_progress: modelLoadProgressMessageOutSchema,
  run_trace: runTraceMessageOutSchema,
  renderer_registered: rendererRegisteredMessageOutSchema,
  renderer_tool_call: rendererToolCallMessageOutSchema,
  chat_resumed: chatResumedMessageOutSchema,
  chat_turn_active: chatTurnActiveMessageOutSchema,
  job_resumed: jobResumedMessageOutSchema,
  acestep_setup_progress: aceStepSetupProgressMessageOutSchema,
  document_proposal: documentProposalMessageOutSchema
} as const;
