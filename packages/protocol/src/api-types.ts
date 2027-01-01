/**
 * @nodetool-ai/protocol – API Entity Types
 *
 * Plain interfaces for HTTP API request/response shapes.
 * These mirror the database models but are transport-only (no class methods).
 * Used by both the backend HTTP handlers and the frontend stores.
 */

import type {
  Edge,
  GraphLink,
  InputMode,
  OutputCorrelation
} from "./graph.js";
import type { ReasoningEffort } from "./reasoning-effort.js";
import type { NodeEffect } from "./platform.js";
import type { GraphNodeUiProperties } from "./api-schemas/workflows.js";
import type { ExampleNeeds } from "./example-needs.js";

// ---------------------------------------------------------------------------
// Media Refs
// ---------------------------------------------------------------------------

/**
 * Discriminator `mimeType` marking an {@link ImageRef} whose `data` holds raw,
 * straight-alpha RGBA8 pixels (`length === width * height * 4`) rather than an
 * encoded image. GPU image ops emit this so an adjacent GPU op can skip the
 * codec; it's the in-flight format, lazily encoded to a real image at any
 * boundary that needs portable bytes (client, storage, file save, Python
 * bridge). Code that reads `data` must go through the shared decode/encode
 * helpers, never assume it is already PNG.
 */
export const RAW_RGBA_MIME = "image/x-raw-rgba";

/**
 * In-flight GPU-texture image (browser only). `texture` holds a live
 * `GPUTexture` (typed `unknown` here so protocol stays WebGPU-free). It exists
 * only inside the in-browser runner for the duration of one run — it is never
 * serialized: a `GPUTexture` can't cross `postMessage`, reach the server, or
 * persist. It MUST be resolved to a CPU backing (raw-RGBA / encoded) at every
 * boundary (see the runner's transport resolve step). Lets chained shader nodes
 * keep the image on the GPU instead of reading back / re-uploading per hop.
 */
export const GPU_TEXTURE_MIME = "image/x-gpu-texture";

/**
 * Preview-bitmap image (browser only). `bitmap` holds a decoded `ImageBitmap`
 * (typed `unknown` here so protocol stays DOM-free). The in-browser runner's
 * worker emits this as its transport format for GPU/raw image outputs: an
 * `ImageBitmap` is transferable across `postMessage` (zero-copy) and paints
 * straight onto a canvas, so the live preview skips the PNG encode → base64 →
 * `<img>` decode round-trip entirely. Like the other in-flight formats it never
 * reaches the server or persists; boundaries that need portable bytes derive
 * them from the bitmap via the shared image codec helpers.
 */
export const BITMAP_IMAGE_MIME = "image/x-imagebitmap";

export interface ImageRef {
  type: "image";
  uri?: string;
  asset_id?: string | null;
  temp_id?: string | null;
  data?: unknown;
  metadata?: Record<string, unknown> | null;
  mimeType?: string;
  width?: number;
  height?: number;
  /**
   * Live `GPUTexture` for the {@link GPU_TEXTURE_MIME} in-flight backing
   * (browser, single run, never serialized). Typed `unknown` to keep protocol
   * WebGPU-free.
   */
  texture?: unknown;
  /**
   * Decoded `ImageBitmap` for the {@link BITMAP_IMAGE_MIME} backing (browser
   * only, never serialized). Typed `unknown` to keep protocol DOM-free.
   */
  bitmap?: unknown;
  /**
   * Monotonic per-bitmap counter. Two distinct `ImageBitmap`s are
   * indistinguishable to structural equality (no enumerable own properties), so
   * memoized consumers compare this to detect a new frame.
   */
  bitmapVersion?: number;
}

/**
 * True when `value` is an in-flight raw-RGBA image (see {@link RAW_RGBA_MIME}):
 * `data` is a `Uint8Array` of `width * height * 4` straight-alpha bytes.
 */
export function isRawRgbaImage(
  value: unknown
): value is ImageRef & { data: Uint8Array; width: number; height: number } {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    v.type === "image" &&
    v.mimeType === RAW_RGBA_MIME &&
    v.data instanceof Uint8Array &&
    typeof v.width === "number" &&
    typeof v.height === "number" &&
    v.width > 0 &&
    v.height > 0 &&
    v.data.length === v.width * v.height * 4
  );
}

/**
 * True when `value` is an in-flight GPU-texture image (see
 * {@link GPU_TEXTURE_MIME}): a live `GPUTexture` plus its dimensions. Only ever
 * valid inside the in-browser runner; callers at a serialize/CPU boundary must
 * resolve it to bytes first.
 */
export function isGpuTextureImage(
  value: unknown
): value is ImageRef & { texture: object; width: number; height: number } {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    v.type === "image" &&
    v.mimeType === GPU_TEXTURE_MIME &&
    typeof v.texture === "object" &&
    v.texture !== null &&
    typeof v.width === "number" &&
    typeof v.height === "number" &&
    v.width > 0 &&
    v.height > 0
  );
}

/**
 * True when `value` is a preview-bitmap image (see {@link BITMAP_IMAGE_MIME}):
 * a live `ImageBitmap` plus its dimensions. Structural check only (no
 * `instanceof ImageBitmap`) so it works in DOM-free environments and tests.
 */
export function isBitmapImage(
  value: unknown
): value is ImageRef & { bitmap: object; width: number; height: number } {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    v.type === "image" &&
    v.mimeType === BITMAP_IMAGE_MIME &&
    typeof v.bitmap === "object" &&
    v.bitmap !== null &&
    typeof v.width === "number" &&
    typeof v.height === "number" &&
    v.width > 0 &&
    v.height > 0
  );
}

/** True when `value` is any in-flight image (raw-RGBA CPU buffer, GPU texture, or preview bitmap). */
export function isInFlightImage(value: unknown): boolean {
  return (
    isRawRgbaImage(value) || isGpuTextureImage(value) || isBitmapImage(value)
  );
}

export interface AudioRef {
  type: "audio";
  uri?: string;
  asset_id?: string | null;
  temp_id?: string | null;
  duration?: number | null;
  data?: unknown;
  metadata?: Record<string, unknown> | null;
}

export interface VideoRef {
  type: "video";
  uri?: string;
  asset_id?: string | null;
  temp_id?: string | null;
  duration?: number | null;
  data?: unknown;
  metadata?: Record<string, unknown> | null;
  format?: string | null;
}

export interface TextRef {
  type: "text";
  uri?: string;
  asset_id?: string | null;
  temp_id?: string | null;
  data?: string | null;
}

export interface DataframeRef {
  type: "dataframe";
  uri: string;
  asset_id?: string | null;
  temp_id?: string | null;
  columns?: ColumnDef[] | null;
  data?: unknown[][] | null;
}

export interface ColumnDef {
  name: string;
  data_type: string;
  description?: string;
}

export interface Model3DRef {
  type: "model_3d";
  uri: string;
  asset_id?: string | null;
  temp_id?: string | null;
}

export interface DocumentRef {
  type: "document";
  uri: string;
  asset_id?: string | null;
  temp_id?: string | null;
}

export interface FolderRef {
  type: "folder";
  uri: string;
  asset_id?: string | null;
}

export interface FontRef {
  type: "font";
  uri: string;
  asset_id?: string | null;
}

export interface AssetRef {
  type: "asset" | "image" | "audio" | "video" | "document" | "text";
  uri: string;
  asset_id?: string | null;
  temp_id?: string | null;
  data?: unknown;
  metadata?: Record<string, unknown> | null;
}

/**
 * Reference to a persisted sketch (image document), editable in the
 * sketch editor and passable between workflow nodes.
 */
export interface SketchRef {
  type: "sketch";
  /** Id of the persisted image document holding the sketch. */
  id?: string | null;
  /** Optional inline sketch document payload. */
  data?: unknown;
}

/**
 * Reference to a persisted timeline sequence, editable in the
 * timeline editor and passable between workflow nodes.
 */
export interface TimelineRef {
  type: "timeline";
  /** Id of the persisted timeline sequence. */
  id?: string | null;
  /** Optional inline timeline document payload. */
  data?: unknown;
}

/**
 * Reference to a persisted script (text-owns-audio document), editable in the
 * script editor and passable between workflow nodes.
 */
export interface ScriptRef {
  type: "script";
  /** Id of the persisted script. */
  id?: string | null;
  /** Optional inline script document payload. */
  data?: unknown;
}

/**
 * Reference to a persisted storyboard, editable in the board editor and
 * passable between workflow nodes. Mirrors ScriptRef / TimelineRef.
 */
export interface StoryboardRef {
  type: "storyboard";
  /** Id of the persisted storyboard. */
  id?: string | null;
  /** Optional inline StoryboardDocument, for tests and the debug harness. */
  data?: unknown;
  /**
   * Set only by a node that created or derived the row in this run. A ref from
   * the picker or from LoadStoryboard never carries it, so a batch cannot
   * write the board a person approved.
   */
  writable?: boolean;
}

/**
 * Reference to a persisted workflow, picked on the canvas and passable
 * between workflow nodes. Mirrors ScriptRef / TimelineRef.
 */
export interface WorkflowDocumentRef {
  type: "workflow";
  /** Id of the persisted workflow. */
  id?: string | null;
}

/**
 * Reference to a persisted mini app, editable in the app builder and
 * passable between workflow nodes. Mirrors ScriptRef / TimelineRef.
 */
export interface ApplicationRef {
  type: "application";
  /** Id of the persisted application. */
  id?: string | null;
}

/**
 * Reference to a persisted JS script document, editable in the script
 * editor and passable between workflow nodes. Mirrors ScriptRef / TimelineRef.
 */
export interface JsScriptRef {
  type: "jsscript";
  /** Id of the persisted JS script. */
  id?: string | null;
}

export interface WorkflowRef {
  type: "workflow_ref";
  id: string;
}

export interface NodeRef {
  type: "node_ref";
  id: string;
}

export interface NPArray {
  type: "np_array";
  uri: string;
  asset_id?: string | null;
  value?: unknown[];
  dtype?: string;
  shape?: number[];
}

export interface SVGElement {
  type: "svg" | "svg_element";
  name?: string;
  value?: string;
  attributes?: Record<string, string>;
  content?: string | null;
  children?: SVGElement[];
}

export interface PlotlyConfig {
  type: "plotly_config";
  data: unknown[];
  layout?: Record<string, unknown>;
  config?: Record<string, unknown>;
}

export interface ChartSeries {
  type?: string;
  x_column?: string | null;
  y_column?: string | null;
  label?: string | null;
  [key: string]: unknown;
}

export interface ChartData {
  type: "chart_data";
  series: ChartSeries[];
  row?: string | null;
  col?: string | null;
  col_wrap?: number | null;
}

export interface ChartConfig {
  type: "chart_config";
  title?: string;
  x_label?: string;
  y_label?: string;
  legend?: boolean;
  data?: ChartData;
  height?: number | null;
  aspect?: number | null;
  x_lim?: [number, number] | null;
  y_lim?: [number, number] | null;
  x_scale?: "linear" | "log" | null;
  y_scale?: "linear" | "log" | null;
  legend_position?: "auto" | "right" | "left" | "top" | "bottom";
  palette?: string | null;
  [key: string]: unknown;
}

export interface Datetime {
  type: "datetime";
  year: number;
  month: number;
  day: number;
  hour?: number;
  minute?: number;
  second?: number;
  microsecond?: number;
  tzinfo?: string | null;
  utc_offset?: number | null;
}

export interface CalendarEvent {
  type: "calendar_event";
  title: string;
  start?: Datetime | null;
  end?: Datetime | null;
  description?: string;
  location?: string;
  all_day?: boolean;
  /** Alias fields used by the frontend */
  start_date?: Datetime | string | null;
  end_date?: Datetime | string | null;
  calendar?: string | null;
  notes?: string | null;
}

// ---------------------------------------------------------------------------
// Asset
// ---------------------------------------------------------------------------

export interface Asset {
  id: string;
  user_id: string;
  parent_id: string | null;
  name: string;
  content_type: string;
  size?: number | null;
  duration?: number | null;
  metadata?: Record<string, unknown> | null;
  /** Sketch document that backs this image asset, if any. */
  sketch_document_id?: string | null;
  workflow_id: string | null;
  node_id?: string | null;
  job_id?: string | null;
  /** Source timeline a video was rendered from, if any. */
  timeline_id?: string | null;
  /** The project the asset belongs to; `"default"` for none. */
  project_id?: string;
  /** The user starred this asset. */
  favorite?: boolean;
  created_at: string;
  /** When the row last changed, a content overwrite included. */
  updated_at?: string;
  /** URL to download/access the asset (computed by API) */
  get_url: string | null;
  /** URL for thumbnail image (computed by API) */
  thumb_url: string | null;
  etag?: string | null;
  /**
   * True when the asset's file is missing: a file referenced in place that
   * is missing or changed since import or relink, or a file gone from its
   * project folder.
   */
  offline?: boolean;
  /** True on an asset that references a file outside its project folder in place. */
  linked?: boolean;
  /** The project-relative path of the asset's file in its project folder. */
  workspace_path?: string;
  /**
   * Set only on a video asset on a local server: the state of its all-intra
   * preview proxy.
   */
  proxy_status?: "none" | "queued" | "running" | "ready" | "failed";
  /** The preview proxy's URL while `proxy_status` is `ready`. Preview only. */
  proxy_url?: string | null;
}

export interface AssetList {
  next: string | null;
  assets: Asset[];
}

export interface AssetUpdateRequest {
  name?: string;
  parent_id?: string | null;
  content_type?: string;
}

// ---------------------------------------------------------------------------
// Workflow
// ---------------------------------------------------------------------------

export interface WorkflowGraph {
  nodes: Node[];
  edges: Edge[];
  /** Lineage links: no value, no execution order. See `GraphLink`. */
  links?: GraphLink[];
}

export interface Workflow {
  id: string;
  user_id?: string;
  project_id?: string;
  name: string;
  tool_name?: string | null;
  description: string;
  tags?: string[] | null;
  thumbnail?: string | null;
  thumbnail_url?: string | null;
  graph: WorkflowGraph;
  input_schema?: Record<string, unknown> | null;
  output_schema?: Record<string, unknown> | null;
  /**
   * Client-owned settings bag. Values nest: the guided creation flow keeps a
   * `setup` record here (PRD § 11.5), and the zod schema and the models layer
   * have always typed it `Record<string, unknown>`.
   */
  settings?: Record<string, unknown> | null;
  package_name?: string | null;
  path?: string | null;
  run_mode?: string | null;
  workspace_id?: string | null;
  required_providers?: string[] | null;
  required_models?: string[] | null;
  /** Set on shipped examples: the models and keys the graph asks for. */
  needs?: ExampleNeeds | null;
  html_app?: string | null;
  /** App-builder document (Puck layout + bindings): `{ version, data }`. */
  app_doc?: Record<string, unknown> | null;
  receive_clipboard?: boolean | null;
  access: string;
  created_at: string;
  updated_at: string;
  etag?: string | null;
}

export interface WorkflowList {
  next: string | null;
  workflows: Workflow[];
}

export interface WorkflowRequest {
  name: string;
  project_id?: string;
  tool_name?: string | null;
  package_name?: string | null;
  path?: string | null;
  description?: string | null;
  tags?: string[] | null;
  access: string;
  graph?: WorkflowGraph;
  /**
   * Client-owned settings bag. Values nest: the guided creation flow keeps a
   * `setup` record here (PRD § 11.5), and the zod schema and the models layer
   * have always typed it `Record<string, unknown>`.
   */
  settings?: Record<string, unknown> | null;
  run_mode?: string | null;
  workspace_id?: string | null;
  html_app?: string | null;
  app_doc?: Record<string, unknown> | null;
  thumbnail?: string | null;
  thumbnail_url?: string | null;
  receive_clipboard?: boolean | null;
}

export interface WorkflowTool {
  id: string;
  name: string;
  tool_name: string;
  description: string;
}

export interface WorkflowToolList {
  tools: WorkflowTool[];
}

// ---------------------------------------------------------------------------
// Thread & Message
// ---------------------------------------------------------------------------

export interface Thread {
  id: string;
  user_id: string;
  project_id?: string;
  /** Workflow this conversation belongs to, or null for global chat. */
  workflow_id?: string | null;
  title: string | null;
  /** "chat" for a conversation, "create" for a Create session. */
  kind?: "chat" | "create";
  created_at: string;
  updated_at: string;
  etag?: string | null;
}

export interface ThreadList {
  next?: string | null;
  threads: Thread[];
}

export interface ThreadCreateRequest {
  title?: string;
  workflow_id?: string | null;
  project_id?: string;
}

export interface ThreadUpdateRequest {
  title: string;
}

export interface ThreadSummarizeRequest {
  provider: string;
  model: string;
  content: string;
}

export interface MessageImageUrlContent {
  type: "image_url";
  image: ImageRef;
}

export interface MessageTextContent {
  type: "text";
  text: string;
}

export interface MessageImageContent {
  type: "image_url";
  image: ImageRef;
}

export interface MessageVideoContent {
  type: "video";
  video: VideoRef;
}

export interface MessageAudioContent {
  type: "audio";
  audio: AudioRef;
}

export interface MessageDocumentContent {
  type: "document";
  /**
   * `title` is the attached file's name. Chat shows it on the attachment
   * card, and providers that take a document title (Anthropic) pass it on.
   */
  document: DocumentRef & { title?: string };
}

export interface MessageThoughtContent {
  type: "thought";
  text: string;
  thought_signature?: string | null;
}

export type MessageContent =
  | MessageTextContent
  | MessageImageContent
  | MessageImageUrlContent
  | MessageVideoContent
  | MessageAudioContent
  | MessageDocumentContent
  | MessageThoughtContent;

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: unknown;
  step_id?: string | null;
  message?: string | null;
  /**
   * Gemini's encrypted reasoning state for the call. Gemini 3 rejects a
   * request whose history replays a function call without it, so the value
   * has to survive the trip through the database.
   */
  thought_signature?: string | null;
}

/**
 * Media-generation request metadata attached to chat messages.
 * When `mode` is "image" or "video", the server interprets the message as a
 * text-to-image / text-to-video request and invokes the provider's media
 * generation API rather than a regular LLM round. The resulting assets are
 * returned as MessageImageContent / MessageVideoContent in the assistant
 * message and stored via the asset service.
 */
export type MediaGenerationMode =
  | "chat"
  | "image"
  | "image_edit"
  | "video"
  | "image_to_video"
  | "reference_to_video"
  | "audio"
  | "music"
  | "audio_to_video"
  | "retake"
  | "extend"
  | "motion_control";

export interface MediaGenerationRequest {
  mode: MediaGenerationMode;
  /** Provider id (e.g. "fal_ai", "openai", "replicate"). */
  provider?: string | null;
  /** Model id for the selected media model. */
  model?: string | null;
  /** Output width in pixels (image or video). */
  width?: number | null;
  /** Output height in pixels (image or video). */
  height?: number | null;
  /** Aspect ratio label, e.g. "16:9". */
  aspect_ratio?: string | null;
  /** Named resolution tier, e.g. "1K", "1080p". */
  resolution?: string | null;
  /** Number of variations to generate (images). */
  variations?: number | null;
  /** Requested duration in seconds (video or music). */
  duration?: number | null;
  /** Voice id for text-to-speech. */
  voice?: string | null;
  /** Speech rate for text-to-speech (0.25 - 4.0). */
  speed?: number | null;
  /** Output audio format (e.g. "mp3", "wav", "pcm"). */
  audio_format?: string | null;
  /** Strength for image-to-image edits (0..1). */
  strength?: number | null;
  /** Sampler steps for image-to-image edits. */
  num_inference_steps?: number | null;
  /** Source image asset id (image_edit / image_to_video). */
  source_asset_id?: string | null;
  /**
   * Keep the audio of the first reference *video* instead of whatever the
   * model would synthesize (reference_to_video). Only some models take it;
   * the provider rejects the request when the selected one does not.
   */
  use_reference_video_audio?: boolean | null;
  /**
   * Which end of the attached clip new footage is added to (extend):
   * "start" adds before the first frame, "end" after the last.
   */
  extend_direction?: "start" | "end" | null;
  /** Extra provider-specific params. */
  extras?: Record<string, unknown> | null;
}

export interface Message {
  type?: "message";
  id?: string | null;
  user_id?: string;
  thread_id?: string | null;
  role: string;
  name?: string | null;
  content?: string | MessageContent[] | Record<string, unknown> | null;
  tool_calls?: ToolCall[] | null;
  tool_call_id?: string | null;
  input_files?: unknown[] | null;
  output_files?: unknown[] | null;
  provider?: string | null;
  model?: string | null;
  cost?: number | null;
  workflow_id?: string | null;
  graph?: Record<string, unknown> | null;
  tools?: string[] | null;
  collections?: string[] | null;
  /**
   * Permission mode for the chat turn. Governs whether the agent's tool calls
   * run automatically, ask for approval, or are blocked:
   * - `"plan"` — read-only; actionable tools are blocked.
   * - `"default"` — read tools auto-run; actions require approval.
   * - `"auto"` — routine work runs unattended; a code action declared high
   *   risk (deletes, publishes, spends) asks for approval once.
   * Omitted defaults to `"default"`.
   */
  permission_mode?: "plan" | "default" | "auto" | null;
  /**
   * Reasoning level for the chat turn. The server forwards it only to models
   * whose `reasoningEffortLevels` include it. Omitted keeps the provider default.
   */
  reasoning_effort?: ReasoningEffort | null;
  /**
   * The read-only `run_search` fan-out primitive — a `run_search` tool next to
   * `run_subtask` whose child loop is restricted to read-only tools and cannot
   * spawn further work. Enabled by default (omitted / `true`); send `false` to
   * remove it from the toolbelt.
   */
  enable_read_only_search?: boolean | null;
  /**
   * Context-specific system-prompt addendum supplied by the originating surface
   * (e.g. the App Builder's build-an-app-UI guidance, an editor's assistant
   * instructions). The server layers it after the base chat system prompt — it
   * augments, never replaces. Omit for plain chat.
   */
  system_prompt?: string | null;
  agent_execution_id?: string | null;
  execution_event_type?: string | null;
  /**
   * The tool_call_id of the enclosing `run_subtask` / `run_search` call when
   * this message was produced inside a sub-agent. Null at the chat root. The
   * chat renders such messages inside the spawning call's card rather than in
   * the main timeline.
   */
  parent_tool_call_id?: string | null;
  /** Sub-agent recursion depth: 0 at the chat root, 1 inside run_subtask. */
  subtask_depth?: number | null;
  workflow_target?: string | null;
  created_at?: string | null;
  /**
   * Media-generation metadata. When present with `mode !== "chat"` the server
   * routes the prompt to the provider's media API instead of a regular LLM
   * turn. Echoed back on assistant messages so the UI can render generation
   * headers (model, variation count, resolution) alongside the output assets.
   */
  media_generation?: MediaGenerationRequest | null;
  /**
   * What the user is looking at when they send the message. The server renders
   * this into the turn context appended to the user message, so the agent
   * knows which documents are open and which one has focus, and can pass their
   * ids to the `ui_*` tools — every one of which requires an explicit document
   * id rather than acting on whatever editor happens to be mounted. It stays
   * out of the system prompt so a change of focus keeps the prompt cache.
   */
  ui_context?: UiContext | null;
}

/** A document open in the workspace, addressable by the `ui_*` tools. */
export interface UiDocumentRef {
  type: UiSurfaceType;
  /**
   * The document's id: `image_documents.id` for sketch, `timeline_sequences.id`
   * for timeline, `storyboards.id`, `scripts.id`, `js_scripts.id` for
   * `jsscript`, `workflows.id` for `workflow`, `applications.id` for
   * `app`, `assets.id` for `svg`, `audio`, `document` and `entity`, and the app run id (the app
   * instance, else the application) for `app_run`, a chat app being run.
   * A `canvas` id names a creative canvas board, which lives in the browser.
   */
  id: string;
  title?: string | null;
}

export type UiSurfaceType =
  | "workflow"
  | "sketch"
  | "timeline"
  | "game"
  | "storyboard"
  | "script"
  | "jsscript"
  | "app"
  | "svg"
  | "audio"
  | "document"
  | "entity"
  | "chat"
  | "app_run"
  | "canvas";

/**
 * Chat surface that sent a turn. Distinct from {@link UiContext.focused}: the
 * user can have a sketch tab focused and still send from workspace chat.
 */
export type ChatSource =
  | "workspace_chat"
  | "workflow_canvas"
  | "sketch_assistant"
  | "timeline_assistant"
  | "game_assistant"
  | "storyboard_assistant"
  | "script_assistant"
  | "jsscript_assistant"
  | "app_builder"
  | "code_assistant"
  | "text_editor"
  | "model3d_assistant"
  | "svg_assistant"
  | "audio_assistant"
  | "document_assistant"
  | "entity_assistant"
  | "app_run"
  | "canvas_assistant";

export interface UiRunReference {
  run_id: string;
  span_id?: string;
}

export interface UiContext {
  /** The surface the user is currently looking at. */
  focused?: UiDocumentRef | null;
  /** Every document open in the workspace, including the focused one. */
  open?: UiDocumentRef[] | null;
  /** What is selected inside the focused document, when anything is. */
  selection?: {
    node_ids?: string[] | null;
    clip_ids?: string[] | null;
    layer_ids?: string[] | null;
    shot_ids?: string[] | null;
    line_ids?: string[] | null;
    component_ids?: string[] | null;
    entity_ids?: string[] | null;
    /** Items selected on a creative canvas. */
    item_ids?: string[] | null;
    behavior_index?: number | null;
    /** The text selected in a Markdown document. */
    text?: string | null;
  } | null;
  /** Chat surface the user typed in. The server names it in the system prompt. */
  source?: ChatSource | null;
  /** The stored run the user asked the agent to inspect. Readers enforce ownership. */
  run?: UiRunReference | null;
  /**
   * How agent edits to the focused Markdown document apply (PRD D2):
   * `"staged"` (default when omitted) holds edits as a proposal for review
   * without touching disk; `"direct"` writes immediately.
   */
  document_edit_mode?: "staged" | "direct" | null;
}

/**
 * Staged proposal emitted over WebSocket when `document_edit_mode` is not
 * `"direct"` and an agent proposes edits to the open Markdown document (PRD D2, R8, R9).
 */
export interface DocumentProposalEvent {
  type: "document_proposal";
  proposal_id: string;
  asset_id: string;
  thread_id: string;
  turn_id: string;
  base_content: string;
  proposed_content: string;
}

export interface MessageCreateRequest {
  role?: string;
  name?: string;
  content?: string | MessageContent[];
  thread_id: string;
}

export interface MessageList {
  next?: string | null;
  messages: Message[];
}

// ---------------------------------------------------------------------------
// Node Metadata
// ---------------------------------------------------------------------------

export interface PropertyTypeMetadata {
  type: string;
  optional: boolean;
  values?: Array<string | number> | null;
  type_args: PropertyTypeMetadata[];
  type_name?: string | null;
}

// Note: The TypeMetadata *class* (with .fromString() etc.) is exported from
// type-metadata.ts. This interface is the JSON-serializable shape used in
// API transport (node metadata, properties, outputs).

export interface Property {
  name: string;
  type: PropertyTypeMetadata;
  default?: unknown;
  title?: string | null;
  description?: string | null;
  min?: number | null;
  max?: number | null;
  values?: Array<string | number> | null;
  json_schema_extra?: Record<string, unknown> | null;
  required: boolean;
}

export interface OutputSlot {
  type: PropertyTypeMetadata;
  name: string;
  stream: boolean;
}

/** FAL.ai list price on generated FAL nodes (API / index JSON uses snake_case). */
export interface FalUnitPricing {
  endpoint_id: string;
  unit_price: number;
  billing_unit: string;
  currency: string;
}

export interface NodeMetadata {
  audio_sink?: "live" | "render";
  title: string;
  description: string;
  namespace: string;
  node_type: string;
  layout: string;
  /**
   * Node body renderer. "content_card" opts the node into the media/text-forward
   * ContentCardBody (variant derived from the primary output type). Absent or
   * "default" uses the generic input/output body.
   */
  body?: string;
  properties: Property[];
  outputs: OutputSlot[];
  primary_output?: string;
  /** Outputs persist as assets under this node id, so its history reloads. */
  auto_save_asset?: boolean;

  recommended_models: UnifiedModel[];
  inline_fields?: string[];
  input_fields?: string[];
  required_settings: string[];
  supports_dynamic_inputs: boolean;
  is_streaming_output: boolean;
  input_mode?: InputMode;
  output_correlation?: Record<string, OutputCorrelation>;
  supports_dynamic_outputs: boolean;
  /**
   * Types a user may pick for a dynamic input slot on this node. Unset means
   * the full type palette.
   */
  allowed_dynamic_slot_types?: PropertyTypeMetadata[];
  /**
   * Per-type cache lifetime for partial runs (seconds, or the `"forever"`
   * sentinel — never `Infinity`, which JSON-serializes to `null`). Only
   * consulted for Computed nodes; unset / `0` means never reuse.
   */
  cache_ttl?: number | "forever";
  /**
   * What running the node does to the world: "pure" (output depends only on
   * inputs), "read" (reads external state, changes nothing), "write" (mutates
   * observable state), "external" (leaves the system). Reactive runs — a
   * mini-app slider drag, a live preview — may traverse "pure" and "read" only;
   * anything else needs an explicit run. Absent is treated as "external".
   */
  effect?: NodeEffect;
  /**
   * Opt-in: re-running the node with identical inputs is safe. Absent means
   * unsafe — cost tracking cannot see external writes, so an unclassified node
   * must not gain `retry` by omission. See docs/workflow-supervisor-design.md §5.3.
   */
  retry_safe?: boolean;
  /**
   * List properties that keep their static items when an edge feeds them:
   * the node receives the connected items followed by the static ones.
   */
  append_static_inputs?: string[];
  model_packs?: ModelPack[];
  fal_unit_pricing?: FalUnitPricing | null;
  /** When true, the node remains runnable but is hidden from default discovery. */
  deprecated?: boolean;
  /**
   * When true, the node is registered and runnable but filtered out of
   * discovery UIs (palette, search) entirely — for internal nodes a user never
   * adds by hand (e.g. agent-runner-inserted steps).
   */
  hidden?: boolean;
  /** Preferred replacement node_type when deprecated is true. */
  replaced_by?: string;
  /**
   * Deployment platforms this node supports. See `@nodetool-ai/protocol`'s
   * Platform type. Absent or empty values are treated as ["node"].
   */
  platforms?: readonly ("node" | "workers" | "edge" | "browser")[];
}

export interface IndexResponse {
  node_metadata: NodeMetadata[];
}

// ---------------------------------------------------------------------------
// Node (API transport shape)
// ---------------------------------------------------------------------------

/** API-transport form of a typed dynamic input slot declaration. */
export interface DynamicSlotMetadata {
  type: PropertyTypeMetadata;
  description?: string;
  default?: unknown;
  required?: boolean;
  min?: number;
  max?: number;
  [key: string]: unknown;
}

export interface Node {
  id: string;
  parent_id?: string | null;
  type: string;
  data?: unknown;
  ui_properties?: GraphNodeUiProperties | null;
  dynamic_properties?: Record<string, unknown>;
  dynamic_inputs?: Record<string, DynamicSlotMetadata>;
  dynamic_outputs?: Record<string, PropertyTypeMetadata>;
  /** How each dynamic output emits; see `NodeDescriptor.dynamic_output_correlation`. */
  dynamic_output_correlation?: Record<string, OutputCorrelation>;
  [key: string]: unknown;
}

export interface Graph {
  nodes: Node[];
  edges: Edge[];
  links?: GraphLink[];
}

// ---------------------------------------------------------------------------
// Job
// ---------------------------------------------------------------------------

export interface JobResponse {
  id: string;
  user_id: string;
  project_id?: string;
  job_type: string;
  workflow_id: string;
  status: string | null;
  /** Human-readable run title (workflow name, or node name for a single-node run). */
  name?: string | null;
  error?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  cost?: number | null;
  error_message?: string | null;
  outputs?: Record<string, unknown> | null;
  etag?: string | null;
}

export interface JobListResponse {
  jobs: JobResponse[];
  next?: string | null;
}

export interface RunJobRequest {
  type?: "run_job_request";
  traceparent?: string;
  job_id?: string | null;
  /** Human-readable title for the run (workflow name, or node name for a single-node run). */
  job_name?: string | null;
  job_type?: string;
  execution_strategy?: string;
  workflow_id: string;
  project_id?: string | null;
  user_id?: string;
  auth_token?: string;
  api_url?: string | null;
  params?: Record<string, unknown> | null;
  messages?: Message[] | null;
  env?: Record<string, unknown>;
  graph?: WorkflowGraph;
  explicit_types?: Record<string, string> | boolean;
  /** Suppress provisional completed events and emit one terminal result snapshot. */
  require_terminal_result?: boolean;
  /** Additive execution relaxations. Omitted values preserve current behavior. */
  execution_options?: RunJobExecutionOptions;
  /**
   * Supervise this run: a node invocation that fails after its own error
   * handling escalates to a supervisor agent, which answers with a verdict.
   * **Off unless the client asks for it** — supervision sends failure context
   * (node inputs, error text) to a model, so it is never implied by anything
   * else on the request. See docs/workflow-supervisor-design.md.
   */
  supervise?: boolean;
  /** Supervisor configuration. Ignored unless `supervise` is true. */
  supervisor?: SupervisorRunOptions;
  resource_limits?: ResourceLimits | null;
  /**
   * The mini app this run belongs to, when it was started by one. Present only
   * for app runs; the server checks the app's spend budget before creating the
   * job and settles the ledger when it finishes.
   */
  application_id?: string | null;
  app_run_id?: string;
  instance_id?: string;
  /** Released version the run executes against; absent for a draft run. */
  application_version?: number | null;
  /**
   * The app operation this run implements, when the app declares more than the
   * one. The ledger stores it alongside the invocation, so per-operation
   * governance reports ("which button costs the money") can be built from real
   * runs. Optional: a client that omits it still runs, its rows just carry no
   * operation.
   */
  operation_id?: string | null;
  /**
   * Wake-up payload for a trigger-driven run: the trigger node whose event
   * started this job, the durable input's id (for idempotent ack), and the
   * event payload itself. Present only for runs started by the trigger
   * dispatcher; absent for interactive/live-test runs.
   */
  trigger_event?: {
    node_id: string;
    payload: unknown;
    input_id: string;
  } | null;
}

/**
 * What a run's supervisor is allowed to be and to spend. Every field is
 * optional: a host that only sets `supervise: true` gets its configured
 * defaults (provider/model) and the kernel's default bounds.
 */
export interface SupervisorRunOptions {
  /** Provider id for the supervising model; defaults to the server's. */
  provider?: string;
  /** Model id for the supervising model; defaults to the server's. */
  model?: string;
  /** Decisions the supervisor may make in this run. */
  max_decisions?: number;
  /** Retries per `(node, invocation)`. */
  max_retries_per_node?: number;
  /** Per-decision wall clock, in ms. */
  decision_timeout_ms?: number;
  /** Dollar ceiling on supervision for the whole run. */
  cost_cap_usd?: number;
}

export interface RunJobExecutionOptions {
  persistence?: "job" | "session";
  event_detail?: "full" | "outputs" | "terminal";
  asset_persistence?: "auto" | "temporary";
}

export interface ResourceLimits {
  max_jobs?: number;
  max_duration_seconds?: number;
}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

/**
 * Canonical registry of model-provider identifiers.
 *
 * This is the single source of truth for provider IDs across the monorepo:
 * the runtime provider registry, the cost calculator, and the web model menu
 * all derive from here instead of re-spelling the literals. Keys are stable
 * UPPER_SNAKE references; values are the wire identifiers stored on models and
 * passed to `getProvider()`.
 *
 * Adding a provider? Add it here first, then register it in
 * `@nodetool-ai/runtime`'s provider index.
 */
export const PROVIDER_IDS = {
  // Hosted LLM / multimodal APIs
  OPENAI: "openai",
  // OpenAI via ChatGPT/Codex OAuth login (no API key — uses the stored
  // Codex OAuth token and the chatgpt.com Codex backend).
  CODEX: "codex",
  ANTHROPIC: "anthropic",
  // Claude via the Claude Agent SDK / `claude` CLI (no API key — uses the
  // machine's logged-in Claude subscription, spawning the CLI as a subprocess).
  CLAUDE_AGENT_SDK: "claude_agent_sdk",
  // Google models via the Antigravity CLI (`agy`) in headless mode (no API
  // key — uses the machine's signed-in Antigravity account, spawning the CLI).
  ANTIGRAVITY: "antigravity",
  // GitHub Copilot via the `copilot` CLI's Agent Client Protocol server (no API
  // key — uses the machine's signed-in Copilot account, spawning the CLI).
  COPILOT: "copilot",
  // Dreamina (CapCut) via the official `dreamina-canvas` CLI for image, video
  // and Seed Audio, and a logged-in Chrome tab for video recreate and music
  // (no API key, local installs only).
  DREAMINA: "dreamina",
  // ChatGPT driven through the NodeTool Chrome extension in the user's own
  // logged-in chatgpt.com tab (no API key, local installs only).
  CHATGPT: "chatgpt",
  // Gemini driven through the NodeTool Chrome extension in the user's own
  // logged-in gemini.google.com tab (no API key, local installs only).
  GEMINI_WEB: "gemini_web",
  // Google Flow driven through the NodeTool Chrome extension in the user's own
  // logged-in flow.google.com tab (no API key, local installs only).
  GOOGLE_FLOW: "google_flow",
  // Suno driven through the NodeTool Chrome extension in the user's own
  // logged-in suno.com tab (no API key, local installs only).
  SUNO: "suno",
  GEMINI: "gemini",
  // Gemini through Vertex AI, billed to the user's Google Cloud project.
  GEMINI_VERTEX: "gemini_vertex",
  GROQ: "groq",
  MISTRAL: "mistral",
  MOONSHOT: "moonshot",
  // Sarvam AI (India): Token Factory chat, Bulbul TTS, Saaras speech-to-text.
  SARVAM: "sarvam",
  MINIMAX: "minimax",
  // Z.ai (Zhipu) GLM chat, GLM-Image and CogVideoX.
  ZAI: "zai",
  DEEPSEEK: "deepseek",
  XAI: "xai",
  COHERE: "cohere",
  OPENROUTER: "openrouter",
  REQUESTY: "requesty",
  OPPER: "opper",
  CHEAPER_INFERENCE: "cheaperinference",
  API_ROUTE: "api_route",
  RUNCRATE: "runcrate",
  STANDARD_COMPUTE: "standardcompute",
  UBERLLM: "uberllm",
  MORSE: "morse",
  ATLARA: "atlara",
  BF16: "bf16",
  KUNAVO: "kunavo",
  TRUSTEDROUTER: "trustedrouter",
  AIGROW: "aigrow",
  SIDEHOP: "sidehop",
  QUICKSILVERPRO: "quicksilverpro",
  TOGETHER: "together",
  ALIBABA: "alibaba",
  // ByteDance BytePlus ModelArk: Seed chat, Seedream images, Seedance video.
  BYTEPLUS: "byteplus",
  CEREBRAS: "cerebras",
  EVOLINK: "evolink",
  GMI: "gmi",
  META: "meta",
  // Cloud marketplaces: Azure OpenAI / Microsoft Foundry deployments and
  // Amazon Bedrock models, reached with the user's own cloud credentials.
  AZURE_OPENAI: "azure_openai",
  BEDROCK: "bedrock",
  // NodeTool's own managed models: curated delegates run on platform keys and
  // metered against the user's credit balance (BYOK providers stay unmetered).
  NODETOOL: "nodetool",
  // Media / 3D / utility APIs
  REPLICATE: "replicate",
  FAL_AI: "fal_ai",
  KIE: "kie",
  // ComfyUI workflows run on cloud.comfy.org. No model list of its own — the
  // API enumerates none — so the provider exists for the key, the settings
  // card, and a provider id on cost records; the `lib.comfy` nodes call it.
  COMFY_CLOUD: "comfy_cloud",
  ELEVENLABS: "elevenlabs",
  ELEVENLABS_MCP: "elevenlabs_mcp",
  DEEPGRAM: "deepgram",
  ASSEMBLYAI: "assemblyai",
  TOPAZ: "topaz",
  REVE: "reve",
  IMAGINEART: "imagineart",
  ATLASCLOUD: "atlascloud",
  HIGGSFIELD: "higgsfield",
  RUNWAY: "runway",
  PIKA: "pika",
  KREA: "krea",
  KREA_ACCOUNT: "krea_account",
  USEAPI: "useapi",
  VGENV: "vgenv",
  TOAPIS: "toapis",
  STUDIOROUTER: "studiorouter",
  KLING: "kling",
  KLING_MCP: "kling_mcp",
  BFL: "bfl",
  GIKY: "giky",
  LOOPLING: "loopling",
  PIXELDOJO: "pixeldojo",
  AKI: "aki",
  MESHY: "meshy",
  RODIN: "rodin",
  // Embeddings / reranking
  VOYAGE: "voyage",
  JINA: "jina",
  ASSETFEED: "assetfeed",
  // Local / self-hosted
  OLLAMA: "ollama",
  LMSTUDIO: "lmstudio",
  LLAMA_CPP: "llama_cpp",
  NODE_LLAMA_CPP: "node_llama_cpp",
  STABLE_DIFFUSION_CPP: "stable_diffusion_cpp",
  // acestep.cpp `ace-server`, local or remote, for music mode.
  ACESTEP: "acestep",
  // A Wan2GP server the user runs, reached over MCP.
  WANGP: "wangp",
  WHISPER_CPP: "whisper_cpp",
  WHISPER_CPP_SERVER: "whisper_cpp_server",
  VLLM: "vllm",
  HUGGINGFACE: "huggingface",
  TRANSFORMERS_JS: "transformers_js",
  // Test-only (gated behind NODETOOL_ENABLE_FAKE_PROVIDER)
  FAKE: "fake"
} as const;

/** A provider identifier known to the registry above. */
export type KnownProviderId = (typeof PROVIDER_IDS)[keyof typeof PROVIDER_IDS];

/**
 * Providers whose generation attempts run through the durable recovery queue
 * (`nodetool_generation_attempts` + `RecoveryWorker`). Shared across
 * `@nodetool-ai/models`, `@nodetool-ai/execution`,
 * `@nodetool-ai/generation-services`, and `@nodetool-ai/websocket`.
 */
export const DURABLE_QUEUE_PROVIDER_IDS = [
  "fal_ai",
  "kling_mcp",
  "elevenlabs_mcp"
] as const;

export type DurableQueueProviderId =
  (typeof DURABLE_QUEUE_PROVIDER_IDS)[number];

/**
 * Spend notice attached to generation requests billed to a user's external
 * account (e.g. Kling, ElevenLabs, Krea account, Runway, Pika). Credits are
 * kept in the service's own unit and never added to USD totals.
 */
export interface AccountSpendNotice {
  readonly service: string;
  readonly accountLabel: string | null;
  readonly requestCount: number;
  /** In the service's own unit. Null when the service does not publish a cost. */
  readonly estimate: { readonly amount: number; readonly unit: string } | null;
  readonly balance: { readonly amount: number; readonly unit: string } | null;
}

/**
 * Codex (ChatGPT-backed) OAuth constants, shared across packages so the login
 * flow (`websocket`), the token resolver (`models`), and the provider
 * (`runtime`) all agree without a cross-layer dependency. The client is the
 * published public Codex CLI app — there is no client secret.
 */
export const CODEX_OAUTH_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const CODEX_OAUTH_AUTHORIZATION_URL =
  "https://auth.openai.com/oauth/authorize";
export const CODEX_OAUTH_TOKEN_URL = "https://auth.openai.com/oauth/token";
export const CODEX_OAUTH_REVOCATION_URL =
  "https://auth.openai.com/oauth/revoke";
export const CODEX_OAUTH_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access"
] as const;
/** ChatGPT backend base URL the Codex routes live under. */
export const CODEX_BACKEND_BASE_URL = "https://chatgpt.com/backend-api/codex";
/** `originator` header the ChatGPT backend expects from a Codex client. */
export const CODEX_DEFAULT_ORIGINATOR = "codex_cli_rs";
/**
 * Codex client version presented to the ChatGPT backend. The backend gates its
 * model allowlist on this: too-old a version yields an empty `/models` list and
 * "model not supported" on `/responses`. Must be ≥ the served models'
 * `minimal_client_version`. Override via `CODEX_CLIENT_VERSION`.
 */
export const CODEX_CLIENT_VERSION = "0.179.0";
/** Loopback port/path the Codex client's redirect URI is registered against. */
export const CODEX_CALLBACK_PORT = 1455;
export const CODEX_CALLBACK_PATH = "/auth/callback";

/**
 * Claude Code OAuth constants — the same public client and endpoints the
 * `claude` CLI uses to sign in with a Claude subscription. Shared across
 * packages so the login flow (`websocket`, `cli`) and the credential store
 * (`runtime`) agree. The client is public: there is no client secret.
 *
 * The resulting tokens are written to the Claude Agent SDK's own credential
 * file, so a NodeTool login and a `claude login` are interchangeable.
 */
export const CLAUDE_CODE_OAUTH_CLIENT_ID =
  "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
/** Consumer sign-in page (claude.ai subscription accounts). */
export const CLAUDE_CODE_OAUTH_AUTHORIZATION_URL =
  "https://claude.com/cai/oauth/authorize";
/** Console sign-in page (API-billed org accounts). */
export const CLAUDE_CODE_OAUTH_CONSOLE_AUTHORIZATION_URL =
  "https://platform.claude.com/oauth/authorize";
export const CLAUDE_CODE_OAUTH_TOKEN_URL =
  "https://platform.claude.com/v1/oauth/token";
/**
 * Redirect used when no loopback listener is reachable from the browser. The
 * console shows the user a `<code>#<state>` string to paste back.
 */
export const CLAUDE_CODE_OAUTH_MANUAL_REDIRECT_URL =
  "https://platform.claude.com/oauth/code/callback";
/**
 * The loopback redirect the `claude` CLI registers: a fixed port, like the
 * Codex client's 1455, so the browser lands on the same address whichever
 * tool started the login. A `claude login` already holding the port is the
 * one expected collision.
 */
export const CLAUDE_CODE_CALLBACK_PORT = 54545;
export const CLAUDE_CODE_CALLBACK_PATH = "/callback";
/** Scopes requested at login. */
export const CLAUDE_CODE_OAUTH_SCOPES = [
  "org:create_api_key",
  "user:profile",
  "user:inference",
  "user:sessions:claude_code",
  "user:mcp_servers",
  "user:file_upload"
] as const;
/**
 * Scopes sent on refresh. Narrower than the login set — the CLI drops
 * `org:create_api_key`, which is only needed to mint an API key at login.
 */
export const CLAUDE_CODE_OAUTH_REFRESH_SCOPES = [
  "user:profile",
  "user:inference",
  "user:sessions:claude_code",
  "user:mcp_servers",
  "user:file_upload"
] as const;
/** Profile endpoint used to label the account (plan tier, email). */
export const CLAUDE_CODE_OAUTH_PROFILE_URL =
  "https://api.anthropic.com/api/oauth/profile";

/**
 * Provider identifier. Resolves to a known {@link PROVIDER_IDS} value with
 * editor autocompletion, but still accepts arbitrary strings — dynamic
 * sub-providers (OpenRouter, HuggingFace inference) and Python-bridged
 * providers (MLX, local HF) supply IDs that aren't enumerated above. The
 * `(string & {})` arm preserves the literal hints while keeping the type open.
 */
export type ProviderId = KnownProviderId | (string & {});

/**
 * Alias of {@link ProviderId}. Retained as the field-type name used across the
 * model interfaces below (`LanguageModel.provider`, `ProviderInfo.provider`, …).
 */
export type Provider = ProviderId;

export type InferenceProvider =
  | "cerebras"
  | "cohere"
  | "fal-ai"
  | "featherless-ai"
  | "fireworks-ai"
  | "groq"
  | "hf-inference"
  | "hyperbolic"
  | "nebius"
  | "novita"
  | "nscale"
  | "openai"
  | "replicate"
  | "sambanova"
  | "scaleway"
  | "together"
  | "zai-org"
  | string;

export interface ProviderInfo {
  provider: Provider;
  capabilities: string[];
  access?: "in_process" | "local_service" | "remote_api";
  display_name?: string;
}

export interface LanguageModel {
  type: string;
  id: string;
  name: string;
  provider: Provider;
  path?: string | null;
  supported_tasks?: string[];
  /**
   * Whether this model supports tool / function calling. `null` or omitted
   * means unknown — callers should treat it as supported by default. Set
   * explicitly to `false` for models the provider declares as
   * non-tool-capable (e.g. HuggingFace inference models, Replicate, OpenAI
   * `o1` family on OpenRouter).
   */
  supports_tools?: boolean | null;
}

export interface EmbeddingModel {
  type: string;
  id: string;
  name: string;
  provider: Provider;
  dimensions?: number;
}

export interface ImageModel {
  type: string;
  id: string;
  name: string;
  provider: Provider;
  path?: string | null;
  supported_tasks?: string[];
  /** Per-model option constraints derived from the provider manifest. */
  resolutions?: string[] | null;
  aspect_ratios?: string[] | null;
}

export interface TTSModel {
  type: string;
  id: string;
  name: string;
  provider: Provider;
  path?: string | null;
  voices?: string[];
  selected_voice?: string;
  /** Optional feature flags such as voice_cloning or language_selection. */
  capabilities?: string[];
  languages?: string[];
  sample_rate?: number | null;
  requires_reference_text?: boolean;
  adapter?: ModelAdapterInfo | null;
  execution?: ModelExecutionAvailability | null;
}

export interface ModelArtifactRef {
  source: "huggingface";
  repo_id: string;
  revision?: string | null;
  path?: string | null;
  /** The files the adapter loads, when it needs only part of the repository. */
  allow_patterns?: string[] | null;
  /** The model type the download service fetches the artifact with, e.g. `tjs.feature_extraction`. */
  model_type?: string | null;
}

export interface ModelAdapterInfo {
  state: "installed" | "missing_dependency" | "unknown";
  reason_code?: string | null;
  reason?: string | null;
  artifact_ref?: ModelArtifactRef | null;
  /** Further repositories the model loads files from. A download fetches each one. */
  extra_artifact_refs?: ModelArtifactRef[] | null;
  /**
   * Set when the adapter checks its own files: whether every file it loads is
   * on disk. It replaces the repository cache check, which cannot see single files.
   */
  files_present?: boolean | null;
}

export interface ModelExecutionAvailability {
  /** User-facing execution origin, kept separate from cache/download state. */
  kind: "local" | "server" | "api" | "unavailable";
  state: "ready" | "download_required" | "unavailable";
  label: "Local" | "Server" | "API" | "Unavailable";
  reason?: string | null;
  /** Stable execution location before the client resolves co-location. */
  execution_site?: "nodetool_host" | "provider" | null;
  /** Runtime or provider name used to build a location-aware explanation. */
  runtime_name?: string | null;
}

export interface ASRModel {
  type: string;
  id: string;
  name: string;
  provider: Provider;
  path?: string | null;
}

export interface RerankModel {
  type: string;
  id: string;
  name: string;
  provider: Provider;
}

export interface MusicModel {
  type: string;
  id: string;
  name: string;
  provider: Provider;
  path?: string | null;
  supported_tasks?: string[];
}

/**
 * A model that synthesizes sound effects, foley, one-shots, or rhythmic loops
 * from a text prompt (`text_to_sound`).
 */
export interface SoundModel {
  type: string;
  id: string;
  name: string;
  provider: Provider;
  path?: string | null;
  supported_tasks?: string[];
}

/**
 * A model that rewrites a recording rather than generating one: voice
 * conversion, isolation and denoise, stem separation, audio super-resolution.
 * Backs the `audio_to_audio` capability and the `audio_to_audio_model`
 * property type.
 */
export interface AudioToAudioModel {
  type: string;
  id: string;
  name: string;
  provider: Provider;
  path?: string | null;
  supported_tasks?: string[];
}

export interface VideoModel {
  type: string;
  id: string;
  name: string;
  provider: Provider;
  path?: string | null;
  supported_tasks?: string[];
  /** Per-model option constraints derived from the provider manifest. */
  durations?: number[] | null;
  resolutions?: string[] | null;
  aspect_ratios?: string[] | null;
}

export interface LlamaModel {
  repo_id: string;
  name?: string;
}

export interface HuggingFaceModel {
  repo_id: string;
  type?: string;
  name?: string;
  path?: string;
  allow_patterns?: string[] | null;
  ignore_patterns?: string[] | null;
  downloaded?: boolean | null;
  size_on_disk?: number | null;
  pipeline_tag?: string | null;
  supported_tasks?: string[] | null;
  trending_score?: number | null;
  image?: string | null;
  description?: string | null;
  tags?: string[] | null;
}

export interface UnifiedModel {
  inpaint_modes?: ("replace" | "layer" | "extract")[] | null;
  id: string;
  name: string;
  provider?: Provider | null;
  type?: string | null;
  repo_id?: string | null;
  path?: string | null;
  artifact_family?: string | null;
  artifact_component?: string | null;
  artifact_confidence?: number | null;
  artifact_evidence?: string[] | null;
  cache_path?: string | null;
  allow_patterns?: string[] | null;
  ignore_patterns?: string[] | null;
  description?: string | null;
  readme?: string | null;
  downloaded?: boolean | null;
  size_on_disk?: number | null;
  pipeline_tag?: string | null;
  tags?: string[] | null;
  has_model_index?: boolean | null;
  downloads?: number | null;
  likes?: number | null;
  supported_tasks?: string[] | null;
  trending_score?: number | null;
  image?: string | null;
  /** See {@link LanguageModel.supports_tools}. Only meaningful for LLMs. */
  supports_tools?: boolean | null;
  /** Voice IDs supported by this model. Only meaningful for TTS models. */
  voices?: string[] | null;
  /** Optional feature flags advertised by TTS models. */
  capabilities?: string[] | null;
  /** Supported language codes/names advertised by TTS models. */
  languages?: string[] | null;
  /** Native output sample rate advertised by a TTS model. */
  sample_rate?: number | null;
  /** Whether cloning requires a transcript of the reference recording. */
  requires_reference_text?: boolean | null;
  /** Local execution adapter facts; independent from downloaded/cache state. */
  adapter?: ModelAdapterInfo | null;
  /** Resolved execution status for presentation and selection gating. */
  execution?: ModelExecutionAvailability | null;
  /** Allowed clip durations (seconds). Only meaningful for video models. */
  durations?: number[] | null;
  /** Allowed output resolutions (e.g. "720p"). Only meaningful for video models. */
  resolutions?: string[] | null;
  /** Allowed aspect ratios (e.g. "16:9"). Only meaningful for video models. */
  aspect_ratios?: string[] | null;
}

export interface ModelPack {
  id?: string;
  name?: string;
  title?: string;
  description?: string;
  category?: string;
  tags?: string[];
  models: UnifiedModel[];
  total_size?: number | null;
}

// ---------------------------------------------------------------------------
// System
// ---------------------------------------------------------------------------

export interface SystemStats {
  cpu_percent: number;
  memory_percent: number;
  memory_used?: number;
  memory_total?: number;
  memory_total_gb?: number;
  memory_used_gb?: number;
  disk_percent?: number;
  gpu_percent?: number;
  gpu_memory_percent?: number;
  vram_total_gb?: number | null;
  vram_used_gb?: number | null;
  vram_percent?: number | null;
}

export interface SecretResponse {
  id?: string | null;
  user_id?: string | null;
  key: string;
  description?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  is_configured: boolean;
  source?: "user" | "server";
  is_unreadable?: boolean;
  is_set?: boolean;
  group?: string;
}

// ---------------------------------------------------------------------------
// Task / Agent
// ---------------------------------------------------------------------------

export interface Task {
  id?: string;
  name?: string;
  title?: string;
  description?: string;
  instructions?: string;
  status?: string;
  steps?: Step[];
  result?: unknown;
  error?: string | null;
  [key: string]: unknown;
}

export interface TaskPlan {
  type?: "task_plan";
  title?: string;
  task?: Task;
  tasks?: Task[];
  steps?: Step[];
}

export interface Step {
  id?: string;
  name?: string;
  instructions?: string;
  status?: string;
  tool?: string | null;
  result?: unknown;
  error?: string | null;
  completed?: boolean;
  start_time?: number;
  [key: string]: unknown;
}

// StepResult is exported from messages.ts (WebSocket message type)

// ---------------------------------------------------------------------------
// Files & Workspace
// ---------------------------------------------------------------------------

export interface FileInfo {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified_at: string;
}

export interface WorkspaceFileInfo {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified_at: string;
}

export interface RepoPath {
  repo_id: string;
  path: string;
  downloaded: boolean;
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

export interface CollectionResponse {
  name: string;
  count: number;
  metadata?: Record<string, unknown>;
  workflow_name?: string | null;
}

export interface CollectionList {
  collections: CollectionResponse[];
  count?: number;
}

export interface CollectionCreate {
  name: string;
  embedding_model: string;
  embedding_provider?: string | null;
  metadata?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

export interface WorkspaceResponse {
  id: string;
  user_id: string;
  project_id?: string;
  name: string;
  path: string;
  is_default?: boolean;
  is_accessible?: boolean;
  description?: string;
  created_at: string;
  updated_at: string;
}

export interface WorkspaceListResponse {
  workspaces: WorkspaceResponse[];
  next?: string | null;
}

export interface WorkspaceCreateRequest {
  name: string;
  description?: string;
  project_id?: string;
}

export interface WorkspaceUpdateRequest {
  name?: string;
  description?: string;
}

// ---------------------------------------------------------------------------
// Workflow Version
// ---------------------------------------------------------------------------

export type WorkflowVersionSaveType =
  | "manual"
  | "autosave"
  | "checkpoint"
  | "restore";

export interface WorkflowVersion {
  id: string;
  workflow_id: string;
  user_id?: string;
  version: number;
  created_at: string;
  name: string;
  description: string;
  save_type: string;
  autosave_metadata?: Record<string, unknown> | null;
  is_pinned?: boolean;
  graph: WorkflowGraph;
}

export interface WorkflowVersionList {
  next: string | null;
  versions: WorkflowVersion[];
}

export interface CreateWorkflowVersionRequest {
  name?: string;
  description?: string;
}

export interface AutosaveWorkflowRequest {
  save_type?: string;
  description?: string;
  force?: boolean;
  client_id?: string | null;
  graph?: WorkflowGraph | null;
  max_versions?: number | null;
}

export interface AutosaveResponse {
  version?: WorkflowVersion | null;
  message: string;
  skipped?: boolean;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export interface SettingWithValue {
  package_name: string;
  env_var: string;
  group: string;
  description: string;
  enum?: string[] | null;
  value?: unknown;
  is_secret: boolean;
}

export interface SettingsResponse {
  settings: SettingWithValue[];
}

export interface SettingsUpdateRequest {
  settings: Record<string, unknown>;
  secrets?: Record<string, unknown>;
}
