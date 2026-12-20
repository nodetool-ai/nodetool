import type { Chunk, ProviderId, ProviderSession } from "@nodetool-ai/protocol/guest";

// Provider identifiers are owned by @nodetool-ai/protocol (the base dependency
// for the whole monorepo). Re-exported here so existing runtime importers keep
// resolving `ProviderId`/`PROVIDER_IDS` from `./types.js`.
export { PROVIDER_IDS } from "@nodetool-ai/protocol/guest";
export type { ProviderId };
// `ProviderSession` is the cross-provider continuation token. It lives in
// @nodetool-ai/protocol so the persistence layer (@nodetool-ai/models) can
// import it without taking a dependency on runtime; re-exported here for
// providers and the chat pipeline.
export type { ProviderSession };

export interface LanguageModel {
  id: string;
  name: string;
  provider: ProviderId;
  /** Execution adapter facts for a model that runs in this process. */
  adapter?: ModelAdapterInfo;
}

export interface ImageModel {
  id: string;
  name: string;
  provider: ProviderId;
  supportedTasks?: string[];
  /**
   * Per-model output-size constraints derived from the provider manifest's
   * enum fields (e.g. FAL's image_size / aspect_ratio). When present the
   * picker offers only these values so users can't request a ratio the
   * endpoint will silently ignore.
   */
  aspectRatios?: string[];
  resolutions?: string[];
  /** Execution adapter facts for a model that runs in this process. */
  adapter?: ModelAdapterInfo;
}

export interface VideoModel {
  id: string;
  name: string;
  provider: ProviderId;
  supportedTasks?: string[];
  /**
   * Per-model option constraints derived from the provider manifest's enum
   * fields. When present the composer offers only these values (e.g. a model
   * that only supports 5s/10s clips), avoiding 422s from unsupported params.
   */
  durations?: number[];
  resolutions?: string[];
  aspectRatios?: string[];
  /** Exact media counts a graph-backed model consumes, when the provider knows them. */
  inputs?: { image: number; video: number; audio: number };
  /**
   * Whether an image-to-video model takes `endImage`: it must have one
   * (`required`), may take one (`optional`), or refuses one (`none`). Absent
   * when the provider cannot tell without the model's live schema.
   */
  endFrame?: VideoEndFrame;
  /** Execution adapter facts for a model whose files run on this host. */
  adapter?: ModelAdapterInfo;
}

/** See {@link VideoModel.endFrame}. */
export type VideoEndFrame = "required" | "optional" | "none";

export interface ModelArtifactRef {
  source: "huggingface";
  repoId: string;
  revision?: string;
  path?: string;
  /** The files the adapter loads, when it needs only part of the repository. */
  allowPatterns?: string[];
  /** The model type the download service fetches the artifact with, e.g. `tjs.feature_extraction`. */
  modelType?: string;
}

export interface ModelAdapterInfo {
  state: "installed" | "missing_dependency" | "unknown";
  reasonCode?: string;
  reason?: string;
  artifactRef?: ModelArtifactRef;
  /** Further repositories the model loads files from. A download fetches each one. */
  extraArtifactRefs?: ModelArtifactRef[];
  /**
   * Set when the adapter checks its own files: whether every file it loads is
   * on disk. It replaces the repository cache check, which cannot see single files.
   */
  filesPresent?: boolean;
}

export interface TTSModel {
  id: string;
  name: string;
  provider: ProviderId;
  voices?: string[];
  capabilities?: string[];
  languages?: string[];
  sampleRate?: number;
  requiresReferenceText?: boolean;
  /** Execution adapter facts reported by the local worker without loading weights. */
  adapter?: ModelAdapterInfo;
}

export interface TextToSpeechParams {
  signal?: AbortSignal;
  text: string;
  model: string;
  voice?: string;
  speed?: number;
  referenceAudio?: Uint8Array;
  referenceText?: string;
  language?: string;
  instructions?: string;
  /** Requested output container; raw-PCM providers may ignore this hint. */
  audioFormat?: string;
}

export interface MusicModel {
  /** Inpaint modes. When omitted, only replace is supported. */
  inpaintModes?: MusicInpaintMode[];
  id: string;
  name: string;
  provider: ProviderId;
  /** Capability hints, e.g. `["text_to_music"]`. */
  supportedTasks?: string[];
  /** Execution adapter facts reported by the local worker without loading weights. */
  adapter?: ModelAdapterInfo;
}

/**
 * A sound-effect / foley / loop generator model (`text_to_sound`).
 */
export interface SoundModel {
  id: string;
  name: string;
  provider: ProviderId;
  /** Capability hints, e.g. `["text_to_sound"]`. */
  supportedTasks?: string[];
  /** Execution adapter facts reported by the local worker without loading weights. */
  adapter?: ModelAdapterInfo;
}

/**
 * A model that takes audio and hands back audio: voice conversion, isolation
 * and denoise, stem separation, audio super-resolution, audio inpaint/extend.
 * None of these generate from a prompt alone, so they belong in no TTS or
 * music picker — offered as one, they fail at call time with nothing to work
 * on. `isAudioTransformNode` in `manifest-models.ts` is what identifies them.
 */
export interface AudioToAudioModel {
  id: string;
  name: string;
  provider: ProviderId;
  /** Capability hints, e.g. `["audio_to_audio"]`. */
  supportedTasks?: string[];
}

export interface AudioToAudioParams {
  signal?: AbortSignal;
  model: AudioToAudioModel;
  /** What the transform should do, for endpoints that take direction. */
  prompt?: string | null;
  /** Target voice, for voice-conversion endpoints that name one. */
  voice?: string | null;
  /** How far from the source to move, for endpoints that take it (0..1). */
  strength?: number | null;
  seed?: number | null;
  /** Requested output container hint (e.g. "mp3", "wav"). */
  audioFormat?: string | null;
  /** Per-call timeout. Providers translate this into a max polling window. */
  timeoutSeconds?: number | null;
}

export interface ASRModel {
  id: string;
  name: string;
  provider: ProviderId;
  /** Execution adapter facts for a model that runs in this process. */
  adapter?: ModelAdapterInfo;
}

export interface AudioChunk {
  timestamp: [number, number];
  text: string;
}

export interface ASRResult {
  text: string;
  chunks?: AudioChunk[];
}

export interface EmbeddingModel {
  id: string;
  name: string;
  provider: ProviderId;
  dimensions?: number;
  /** Execution adapter facts for a model that runs in this process. */
  adapter?: ModelAdapterInfo;
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  thought_signature?: string;
  /** Raw Gemini parts to echo back (preserves thought content). */
  _rawGeminiParts?: unknown[];
  /** Original Chat Completions reasoning, bound to the model that issued the call. */
  _chatToolReasoning?: { provider: ProviderId; model: string; content: string };
  _anthropicThinkingBlocks?: AnthropicThinkingBlock[];
}

export type AnthropicThinkingBlock =
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "redacted_thinking"; data: string };

export type ProviderThinkingDisplay = "summarized" | "omitted";

export type ProviderThinkingConfig =
  | {
      type: "adaptive";
      display?: ProviderThinkingDisplay;
    }
  | {
      type: "manual";
      budgetTokens: number;
      display?: ProviderThinkingDisplay;
    }
  | {
      type: "disabled";
    };

export type ProviderEffort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ProviderCacheControl {
  type: "ephemeral";
  ttl?: "5m" | "1h";
}

export type ProviderToolCaller =
  | "direct"
  | "code_execution_20250825"
  | "code_execution_20260120"
  | "code_execution_20260521";

/**
 * Canonical name for the web-search tool. Providers with a built-in web search
 * (`supportsNativeWebSearch`) render a tool with this name as their native
 * server-side search instead of a function call; everyone else falls back to
 * the SerpAPI-backed `WebSearchTool`.
 */
export const WEB_SEARCH_TOOL_NAME = "web_search";

/**
 * Canonical name for the image-generation tool. Providers with a built-in,
 * server-side image generator (`supportsNativeImageGeneration`, e.g. the
 * OpenAI Responses `image_generation` tool) render a tool with this name as
 * their native tool: the generated image arrives inside the model turn as an
 * `image_generation_call` output item — there is no function-call round-trip —
 * and the provider surfaces it as image content on the assistant message.
 * Providers without native support fall back to a function tool that calls
 * `textToImage`/`imageToImage`.
 */
export const IMAGE_GENERATION_TOOL_NAME = "image_generation";

export interface ProviderTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  inputExamples?: Record<string, unknown>[];
  cacheControl?: ProviderCacheControl;
  strict?: boolean;
  deferLoading?: boolean;
  allowedCallers?: ProviderToolCaller[];
  type?: "function" | "code_interpreter";
  /**
   * Optional self-contained executor for this tool. When present,
   * {@link BaseProvider.generateLoop} (and the Claude Agent SDK MCP handlers)
   * dispatch the tool call to `execute` directly, instead of routing it through
   * the harness-supplied `executeTool` callback. Returns the result fed back to
   * the model — plain text, or {@link MessageContent} blocks for results that
   * carry images. Tools without `execute` still flow through `executeTool`.
   */
  execute?: (
    args: Record<string, unknown>,
    toolCallId?: string
  ) => Promise<string | MessageContent[]>;
  /**
   * When `true`, the agentic loop ends after this tool runs: `generateLoop`
   * finishes emitting the current turn's results, then stops iterating (and the
   * Claude Agent SDK loop is aborted). Use for tools that signal completion
   * (e.g. a `finish`/`submit` tool). Defaults to falsy (loop continues).
   */
  terminal?: boolean;
}

/**
 * A user-defined skill handed to a provider that drives its own agent loop.
 *
 * The Claude Agent SDK has a native skill mechanism (a `Skill` tool with
 * progressive disclosure), but it only discovers skills from the filesystem
 * via `settingSources` — which {@link ClaudeAgentProvider} deliberately locks
 * to `[]`. This shape lets the harness hand the user's DB-backed skills to the
 * provider, which materializes them as an isolated local plugin so the native
 * loop can list and load them on demand. Providers that don't own their loop
 * (the base `generateLoop`) ignore it; those receive skills baked into the
 * system prompt instead.
 */
export interface ProviderSkill {
  /** Filesystem-safe skill name (matches the SKILL.md `name` frontmatter). */
  name: string;
  /** One-line "when to use this" summary shown in the skill listing. */
  description: string;
  /** The full skill instructions (the SKILL.md body). */
  content: string;
}

export interface MessageTextContent {
  type: "text";
  text: string;
  citations?: MessageCitation[];
}

export interface MessageImageContent {
  type: "image_url";
  image: {
    uri?: string;
    data?: Uint8Array | string;
    mimeType?: string;
  };
}

export interface MessageAudioContent {
  type: "audio";
  audio: {
    uri?: string;
    data?: Uint8Array | string;
    mimeType?: string;
  };
}

export interface MessageVideoContent {
  type: "video";
  video: {
    uri?: string;
    data?: Uint8Array | string;
    mimeType?: string;
  };
}

export interface MessageDocumentContent {
  type: "document";
  document: {
    uri?: string;
    data?: Uint8Array | string;
    mimeType?: string;
    title?: string;
  };
  citations?: boolean;
  context?: string;
}

interface MessageDocumentCitationBase {
  citedText: string;
  documentIndex: number;
  documentTitle?: string | null;
  fileId?: string | null;
}

export interface MessageCharCitation extends MessageDocumentCitationBase {
  type: "char_location";
  startCharIndex: number;
  endCharIndex: number;
}

export interface MessagePageCitation extends MessageDocumentCitationBase {
  type: "page_location";
  startPageNumber: number;
  endPageNumber: number;
}

export interface MessageContentBlockCitation extends MessageDocumentCitationBase {
  type: "content_block_location";
  startBlockIndex: number;
  endBlockIndex: number;
}

export interface MessageWebSearchCitation {
  type: "web_search_result_location";
  citedText: string;
  encryptedIndex: string;
  url: string;
  title?: string | null;
}

export interface MessageSearchResultCitation {
  type: "search_result_location";
  citedText: string;
  searchResultIndex: number;
  source: string;
  title?: string | null;
  startBlockIndex: number;
  endBlockIndex: number;
}

export type MessageCitation =
  | MessageCharCitation
  | MessagePageCitation
  | MessageContentBlockCitation
  | MessageWebSearchCitation
  | MessageSearchResultCitation;

export type MessageContent =
  | MessageTextContent
  | MessageImageContent
  | MessageAudioContent
  | MessageVideoContent
  | MessageDocumentContent;

export interface ProviderToolErrorResult {
  content: string | MessageContent[];
  isError: true;
}

export type ProviderToolResult =
  | string
  | MessageContent[]
  | ProviderToolErrorResult;

export function isProviderToolErrorResult(
  result: ProviderToolResult
): result is ProviderToolErrorResult {
  return (
    typeof result === "object" &&
    !Array.isArray(result) &&
    result.isError === true
  );
}

export interface Message {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | MessageContent[] | null;
  toolCalls?: ToolCall[] | null;
  toolCallId?: string | null;
  isError?: boolean;
  threadId?: string | null;
  /** Provider-specific raw parts to echo back (e.g., Gemini thought parts). */
  _rawGeminiParts?: unknown[];
  _anthropicThinkingBlocks?: AnthropicThinkingBlock[];
}

/**
 * A reusable entity (character, prop, location, style) riding along with a
 * generation call for cross-shot consistency. Any provider consumer — nodes,
 * the chat WebSocket, CLI — can attach these to the params; {@link BaseProvider}
 * expands them centrally before the concrete provider runs: the descriptor
 * joins the prompt as a `Consistency references:` block, and on image-editing
 * tasks the reference image bytes are appended to the source-image list.
 */
export interface EntityReference {
  /** Display name, referenced from the prompt text. */
  name: string;
  /** Canonical visual descriptor injected into the prompt. */
  descriptor?: string | null;
  /** Encoded reference image bytes (routed to image inputs on editing tasks). */
  image?: Uint8Array | null;
}

/**
 * A reference image a video model conditions on, with the name the prompt can
 * call it by. Unlike {@link EntityReference}, it reaches the provider: only a
 * provider with a reference mode reads it, and every other provider ignores it.
 */
export interface NamedReferenceImage {
  name: string;
  image: Uint8Array;
}

/**
 * Output alpha: `transparent` asks for an RGBA PNG, `opaque` forbids alpha,
 * `auto` lets the model decide.
 */
export type ImageBackground = "auto" | "transparent" | "opaque";

/** How long a reasoning image model thinks before it draws. */
export type ImageThinkingLevel = "minimal" | "medium" | "high";

export interface TextToImageParams {
  model: ImageModel;
  prompt: string;
  /** Consistency entities; descriptors join the prompt (t2i takes no images). */
  entities?: EntityReference[] | null;
  negativePrompt?: string | null;
  width?: number;
  height?: number;
  aspectRatio?: string | null;
  resolution?: string | null;
  quality?: string | null;
  /** Output alpha, for models that can return a transparent PNG. */
  background?: ImageBackground | null;
  /** Reasoning depth, for models that think before drawing. */
  thinkingLevel?: ImageThinkingLevel | null;
  guidanceScale?: number | null;
  numInferenceSteps?: number | null;
  seed?: number | null;
  scheduler?: string | null;
  safetyCheck?: boolean | null;
  /**
   * Optional logical batching scope (e.g. a storyboard board + batch ID).
   * Providers that coalesce concurrent requests into one upstream batch only
   * combine calls sharing the same non-empty `batchScope`.
   */
  batchScope?: string | null;
  /**
   * Cancellation for the upstream request. Providers that can abort their
   * transport honor it; the rest ignore it (the caller still discards the
   * result). Optional so provider implementations opt in individually.
   */
  signal?: AbortSignal;
}

export interface ImageToImageParams {
  model: ImageModel;
  prompt: string;
  /**
   * Consistency entities; descriptors join the prompt and reference images are
   * appended to the source-image list (after the caller's own images).
   */
  entities?: EntityReference[] | null;
  negativePrompt?: string | null;
  targetWidth?: number | null;
  targetHeight?: number | null;
  aspectRatio?: string | null;
  resolution?: string | null;
  quality?: string | null;
  /** Output alpha, for models that can return a transparent PNG. */
  background?: ImageBackground | null;
  /** Reasoning depth, for models that think before drawing. */
  thinkingLevel?: ImageThinkingLevel | null;
  guidanceScale?: number | null;
  numInferenceSteps?: number | null;
  strength?: number | null;
  seed?: number | null;
  scheduler?: string | null;
  /**
   * Optional logical batching scope (e.g. a storyboard board + batch ID).
   * Providers that coalesce concurrent requests into one upstream batch only
   * combine calls sharing the same non-empty `batchScope`.
   */
  batchScope?: string | null;
  /**
   * Cancellation for the upstream request. Providers that can abort their
   * transport honor it; the rest ignore it (the caller still discards the
   * result). Optional so provider implementations opt in individually.
   */
  signal?: AbortSignal;
}

/**
 * Inpaint (mask-guided edit): regenerate the masked region of one or more
 * source images according to a prompt. Identical to {@link ImageToImageParams}
 * but the `mask` is required — endpoints are selected and routed by their
 * declared mask field. White pixels in the mask mark the region to regenerate.
 */
export interface InpaintingParams extends ImageToImageParams {
  /** Mask image — white pixels indicate the region to regenerate. */
  mask: Uint8Array;
}

/**
 * Increase the resolution / detail of an image. Some upscalers (e.g. Clarity,
 * Magic Refiner) accept a guiding `prompt` and `creativity` to hallucinate
 * detail; pure ESRGAN-style models ignore them.
 */
export interface UpscaleImageParams {
  model: ImageModel;
  /** Target magnification factor, e.g. 2 or 4. */
  scale?: number | null;
  prompt?: string | null;
  /** 0–1 hint for how much new detail the model may invent. */
  creativity?: number | null;
  seed?: number | null;
  /**
   * Target size tier, e.g. `2K`, `4K`, `8K`, for upscalers that take a tier
   * instead of a factor.
   */
  resolution?: string | null;
  signal?: AbortSignal;
}

/**
 * How far to grow the canvas on each side, in source-image pixels.
 *
 * Endpoints spell outpainting three ways: per-side pixel counts
 * (`fal-ai/image-apps-v2/outpaint`), per-side booleans plus one ratio
 * (`fal-ai/wan-vace-14b/outpainting`), and a target canvas or aspect ratio
 * (`bria/expand-image`, `fal-ai/ltx-2.3-quality/outpaint`). Pixels are the one
 * spelling that carries the others' information, so callers state pixels and
 * each provider reduces them to what its endpoint declares.
 */
export interface OutpaintPadding {
  left?: number | null;
  right?: number | null;
  top?: number | null;
  bottom?: number | null;
}

/**
 * Outpaint (uncrop): keep the source image and generate new content in the
 * area the padding adds around it. The inverse of {@link InpaintingParams} —
 * inpainting repaints inside the frame, outpainting extends past it.
 */
export interface OutpaintImageParams {
  model: ImageModel;
  /** What belongs in the new area; blank lets the model continue the scene. */
  prompt?: string | null;
  entities?: EntityReference[] | null;
  negativePrompt?: string | null;
  padding?: OutpaintPadding | null;
  /** Target canvas aspect ratio, for endpoints that expand to one. */
  aspectRatio?: string | null;
  seed?: number | null;
  signal?: AbortSignal;
}

/** Remove the background from an image, returning an image with alpha. */
export interface RemoveBackgroundParams {
  model: ImageModel;
}

export interface EstimateDepthParams {
  model: ImageModel;
  signal?: AbortSignal;
}

/** A cross-encoder that scores how well each document answers a query. */
export interface RerankModel {
  id: string;
  name: string;
  provider: ProviderId;
  /** Execution adapter facts for a model that runs in this process. */
  adapter?: ModelAdapterInfo;
}

export interface RerankParams {
  model: string;
  query: string;
  documents: string[];
  /** Keep only the best this many documents. All documents when unset. */
  topK?: number;
  signal?: AbortSignal;
}

/** One scored document. `index` points into the input `documents`. */
export interface RerankResult {
  index: number;
  /** Relevance from 0 to 1. Higher is more relevant. */
  score: number;
}

/** A rectangle in source-image pixels. */
export interface ImageBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A click that includes or excludes a region, in source-image pixels. */
export interface SegmentPoint {
  x: number;
  y: number;
  /** true = the object is here; false = it is not. */
  include: boolean;
}

/**
 * Segment an image into object masks. The prompts are alternatives, not a
 * pipeline: a `prompt` names the concept to find ("the dog"), `points` and
 * `box` point at one object, and passing none asks the model for whatever it
 * finds. A model serves only the prompt kinds its endpoint declares.
 */
export interface SegmentImageParams {
  model: ImageModel;
  /** Concept to segment, for text-promptable models. */
  prompt?: string | null;
  points?: SegmentPoint[] | null;
  box?: ImageBox | null;
  /** Upper bound on how many masks to return. */
  maxMasks?: number | null;
  /** Drop masks the model scores below this (0–1). */
  minConfidence?: number | null;
  /**
   * Objects to extract, one result each, in order. For generative
   * segmenters that cut objects out by description.
   */
  objects?: string[] | null;
  /**
   * A copy of the image with a box, circle or arrow drawn on the target,
   * for generative segmenters in crowded scenes.
   */
  markedImage?: Uint8Array | null;
  /**
   * Where a cutout sits: `original` keeps the source coordinates, `centered`
   * centers it with even transparent margins.
   */
  placement?: "original" | "centered" | null;
  resolution?: string | null;
  thinkingLevel?: ImageThinkingLevel | null;
  signal?: AbortSignal;
}

/** One object found by {@link SegmentImageParams}. */
export interface ImageSegmentationMask {
  /** Encoded mask image — white inside the object, black outside. */
  mask: Uint8Array;
  mimeType: string;
  /** Mask size in pixels, when the provider reports it. */
  width?: number | null;
  height?: number | null;
  /** What the model called this object, when it names them. */
  label?: string | null;
  /** Model confidence 0–1, when the model scores its masks. */
  confidence?: number | null;
  /** Bounding box in source-image pixels, when the provider reports one. */
  box?: ImageBox | null;
  /**
   * The object itself on a transparent background (RGBA PNG), when the model
   * cuts objects out. `mask` is then the cutout's alpha channel.
   */
  cutout?: Uint8Array | null;
}

/**
 * Re-light a subject according to a text prompt and/or a background reference.
 */
export interface RelightImageParams {
  model: ImageModel;
  prompt?: string | null;
  negativePrompt?: string | null;
  seed?: number | null;
}

/** Convert a raster image into a vector (SVG) representation. */
export interface VectorizeImageParams {
  model: ImageModel;
}

/** Fields every Nano Banana 3 style image task shares. */
interface ReasoningImageParams {
  model: ImageModel;
  aspectRatio?: string | null;
  /** Size tier, e.g. `1K`, `2K`, `4K`, `8K`. */
  resolution?: string | null;
  thinkingLevel?: ImageThinkingLevel | null;
  seed?: number | null;
  signal?: AbortSignal;
}

/** Generate an editable layered SVG from a prompt. */
export interface SvgLayeringParams extends ReasoningImageParams {
  prompt: string;
  /** Reference images the design should follow. */
  images?: Uint8Array[] | null;
}

/**
 * An SVG layering result. `data` and `mimeType` name the SVG, the shape the
 * generation seam saves as the asset.
 */
export interface SvgLayeringResult {
  /** The SVG document. */
  data: Uint8Array;
  mimeType: "image/svg+xml";
  /** A flattened raster preview, when the provider returns one. */
  preview?: Uint8Array | null;
  previewMimeType?: string | null;
  /** Text the model returned with the result. */
  description?: string | null;
}

/** Generate an image from a video's content and a prompt. */
export interface VideoToImageParams extends ReasoningImageParams {
  prompt: string;
  /** MIME type of the video, when the caller knows it. */
  videoMimeType?: string | null;
  /** Extra reference images. */
  images?: Uint8Array[] | null;
}

/**
 * Split an image into full-canvas registered layers. Layer 0 is the
 * background with the foreground removed and inpainted, later layers hold
 * the foreground elements on transparency at their original position.
 */
export interface LayerDecompositionParams extends ReasoningImageParams {
  /** Ordered layer descriptions, background first. Overrides `numLayers`. */
  layers?: string[] | null;
  /** Layer count when `layers` is unset. */
  numLayers?: number | null;
  /** Extra instructions. */
  prompt?: string | null;
}

/** The kinds of per-pixel map {@link BaseProvider.densePerception} returns. */
export const DENSE_PERCEPTION_TASKS = [
  "metric_depth",
  "surface_normals",
  "instance_segmentation"
] as const;
export type DensePerceptionTask = (typeof DENSE_PERCEPTION_TASKS)[number];

/**
 * Read a per-pixel map off an image: metric depth, camera-space surface
 * normals (RGB = xyz), or instance segmentation (one flat color per object).
 */
export interface DensePerceptionParams extends ReasoningImageParams {
  task: DensePerceptionTask;
  /** Object category to segment, for `instance_segmentation`. */
  target?: string | null;
  /** Extra steering instructions. */
  prompt?: string | null;
}

export interface DensePerceptionResult {
  /** Lossless map at the input's size. */
  data: Uint8Array;
  mimeType: string;
  task: DensePerceptionTask;
  description?: string | null;
}

/**
 * Musical facts and provider hooks that every music call can take. A
 * provider that cannot use a field ignores it.
 */
export interface MusicConditioning {
  /** Tempo in beats per minute. */
  bpm?: number;
  /** Key and mode, e.g. "A minor". Unset lets the model choose. */
  key?: string;
  /** Beats per bar. */
  timeSignature?: number;
  /**
   * Settings that only one provider reads, e.g. `lm_model`, `steps` and
   * `audio_codes` for `acestep`. Other providers ignore them.
   */
  providerOptions?: Record<string, unknown> | null;
  /**
   * A provider with its own job queue calls this before its first await when
   * the job must wait behind an earlier job, and then calls `onRunning` when
   * the job starts. A provider that never calls it runs the job at once.
   */
  onQueued?: () => void;
  /** Called when a queued job leaves the provider's queue and starts. */
  onRunning?: () => void;
}

/**
 * Generate music / instrumental audio from a text prompt. Mirrors the
 * `TextTo<Media>Params` pattern. Music providers return a fully-encoded audio
 * file (mp3/wav/flac), so {@link BaseProvider.textToMusic} resolves to an
 * {@link EncodedAudioResult} rather than raw PCM samples.
 */
export interface TextToMusicParams extends MusicConditioning {
  signal?: AbortSignal;
  model: MusicModel;
  /** Free-text description of the desired music (style, mood, instruments). */
  prompt: string;
  /** Optional song lyrics for vocal models (e.g. Suno, ACE-Step, MiniMax). */
  lyrics?: string | null;
  /** Requested duration in seconds (providers clamp to their own limits). */
  durationSeconds?: number | null;
  seed?: number | null;
  /** Requested output container hint (e.g. "mp3", "wav"). */
  audioFormat?: string | null;
  /** Per-call timeout. Providers translate this into a max polling window. */
  timeoutSeconds?: number | null;
}

/**
 * The music tasks a {@link MusicModel} can list in `supportedTasks`. Each one
 * is a provider capability of the same name and one `BaseProvider` method:
 *
 * - `text_to_music`: {@link BaseProvider.textToMusic}, prompt and lyrics in.
 * - `music_cover`: {@link BaseProvider.musicCover}, re-render a song in a new
 *   style while it keeps its melody and structure.
 * - `music_extend`: {@link BaseProvider.musicExtend}, continue a song forward
 *   or add an intro before it.
 * - `music_inpaint`: {@link BaseProvider.musicInpaint}, regenerate a time
 *   window, add a layer over the song, or extract one part of it.
 * - `stem_separation`: {@link BaseProvider.separateStems}, split a finished
 *   mix into stems.
 */
export const MUSIC_TASKS = [
  "text_to_music",
  "music_cover",
  "music_extend",
  "music_inpaint",
  "stem_separation"
] as const;
export type MusicTask = (typeof MUSIC_TASKS)[number];

/** Fields every music task that starts from an existing song shares. */
export interface MusicSourceParams extends MusicConditioning {
  signal?: AbortSignal;
  model: MusicModel;
  /** Target style, mood and instruments for the new audio. */
  prompt?: string | null;
  /** Lyrics for the new audio, for vocal models. */
  lyrics?: string | null;
  /** MIME type of the source audio, when the caller knows it. */
  sourceMimeType?: string | null;
  seed?: number | null;
  /** Requested output container hint (e.g. "mp3", "wav"). */
  audioFormat?: string | null;
  /** Per-call timeout. Providers translate this into a max polling window. */
  timeoutSeconds?: number | null;
}

/** Re-render a song in a new style, keeping its melody and structure. */
export interface MusicCoverParams extends MusicSourceParams {
  /** A second song whose timbre and style the result should take. */
  styleReference?: Uint8Array | null;
  /**
   * How closely the result follows the source audio, 0..1. High keeps the
   * source, low gives the prompt more room.
   */
  strength?: number | null;
  /** Style of the source, for endpoints that edit from one style to another. */
  sourcePrompt?: string | null;
  /** Lyrics of the source, for endpoints that edit from one text to another. */
  sourceLyrics?: string | null;
  /** Ask for a result without vocals. */
  instrumental?: boolean | null;
}

/** Continue a song. Either side may be set, or both. */
export interface MusicExtendParams extends MusicSourceParams {
  /** Seconds of new audio to add after the end. */
  extendAfterSeconds?: number | null;
  /** Seconds of new audio to add before the start. */
  extendBeforeSeconds?: number | null;
  /**
   * Point in the source, in seconds, where the continuation branches off.
   * Audio after it is replaced. Unset means the end of the source.
   */
  continueAtSeconds?: number | null;
}

/**
 * What {@link BaseProvider.musicInpaint} does inside the window:
 * `replace` regenerates it, `layer` adds a new part (`track`) over the song,
 * `extract` isolates one part (`track`) of the song.
 */
export type MusicInpaintMode = "replace" | "layer" | "extract";

export interface MusicInpaintParams extends MusicSourceParams {
  /** Window start in seconds. Unset means the start of the song. */
  startSeconds?: number | null;
  /** Window end in seconds. Unset means the end of the song. */
  endSeconds?: number | null;
  /** Defaults to `replace`. */
  mode?: MusicInpaintMode | null;
  /** The part to add or extract, e.g. `vocals`, `drums`, `bass`. */
  track?: string | null;
}

export interface StemSeparationParams {
  signal?: AbortSignal;
  model: MusicModel;
  /** MIME type of the source audio, when the caller knows it. */
  sourceMimeType?: string | null;
  /** Requested output container hint (e.g. "mp3", "wav"). */
  audioFormat?: string | null;
  /** Per-call timeout. Providers translate this into a max polling window. */
  timeoutSeconds?: number | null;
}

/** One separated part of a mix. */
export interface AudioStem {
  /** The part's name as the provider reports it, e.g. `vocals`, `drums`. */
  name: string;
  data: Uint8Array;
  mimeType: string;
}

export interface StemSeparationResult {
  stems: AudioStem[];
}

/**
 * Generate a sound effect, foley clip, one-shot, or loop from a text prompt
 * (`text_to_sound`). Resolves to an encoded audio file (mp3/wav/m4a).
 */
export interface TextToSoundParams {
  signal?: AbortSignal;
  model: SoundModel;
  /** Free-text description of the desired sound effect or loop. */
  prompt: string;
  /** Requested duration in seconds when the provider supports it. */
  durationSeconds?: number | null;
  /** Generate a seamless loop (`true`) or a one-shot (`false`, default). */
  loop?: boolean | null;
  /** Optional tempo in beats per minute for rhythmic loops or stingers. */
  bpm?: number | null;
  /** Requested output container hint (e.g. "mp3", "wav", "m4a"). */
  audioFormat?: string | null;
  /** Per-call timeout. Providers translate this into a max polling window. */
  timeoutSeconds?: number | null;
  /** Provider-specific extra options. */
  providerOptions?: Record<string, unknown> | null;
}

export interface TextToVideoParams {
  model: VideoModel;
  prompt: string;
  /** Consistency entities; descriptors join the prompt (text-only for video). */
  entities?: EntityReference[] | null;
  /** Reference images for providers with a reference mode. */
  references?: NamedReferenceImage[] | null;
  negativePrompt?: string | null;
  numFrames?: number | null;
  /** Requested duration in seconds (provider decides fps). */
  durationSeconds?: number | null;
  aspectRatio?: string | null;
  resolution?: string | null;
  guidanceScale?: number | null;
  numInferenceSteps?: number | null;
  seed?: number | null;
  /** Per-call timeout. Providers translate this into a max polling window. */
  timeoutSeconds?: number | null;
  /**
   * Cancellation for the upstream request. Providers that can abort their
   * transport honor it; the rest ignore it (the caller still discards the
   * result). Optional so provider implementations opt in individually.
   */
  signal?: AbortSignal;
}

export interface ImageToVideoParams {
  model: VideoModel;
  prompt?: string | null;
  /** Optional final frame for models that interpolate between two images. */
  endImage?: Uint8Array | null;
  /**
   * Consistency entities; descriptors join the prompt. Images are NOT appended
   * here — the image list's first frame drives the animation, so extra images
   * would change its meaning.
   */
  entities?: EntityReference[] | null;
  /**
   * Reference images for providers with a reference mode, which condition on
   * them beside the start frame. The rest ignore them.
   */
  references?: NamedReferenceImage[] | null;
  negativePrompt?: string | null;
  numFrames?: number | null;
  /** Requested duration in seconds (provider decides fps). */
  durationSeconds?: number | null;
  aspectRatio?: string | null;
  resolution?: string | null;
  guidanceScale?: number | null;
  numInferenceSteps?: number | null;
  seed?: number | null;
  /** Per-call timeout. Providers translate this into a max polling window. */
  timeoutSeconds?: number | null;
  /**
   * Cancellation for the upstream request. Providers that can abort their
   * transport honor it; the rest ignore it (the caller still discards the
   * result). Optional so provider implementations opt in individually.
   */
  signal?: AbortSignal;
}

export interface ReferenceToVideoInputs {
  images: Uint8Array[];
  videos: Uint8Array[];
  audios?: Uint8Array[];
}

export interface ReferenceToVideoParams extends TextToVideoParams {
  /** Allow conditioning on audio tracks carried by reference videos. */
  useReferenceVideoAudio?: boolean | null;
}

/**
 * Transform an existing video into a restyled / edited video, guided by a
 * prompt (e.g. style transfer, motion restyle). Mirrors `ImageToImageParams`
 * for the video domain.
 */
/**
 * How a video-to-video model reuses the source video:
 * - `creative_remix`: remake the same ad or clip with the user's own product and characters.
 * - `object_swap`: keep the actions and camera work, replace only the named content.
 * - `motion_transfer`: keep the motion and camera work, the subject in the reference images performs it.
 */
export type VideoRecreateMode = "creative_remix" | "object_swap" | "motion_transfer";

export interface VideoToVideoParams {
  model: VideoModel;
  prompt?: string | null;
  /** Recreate mode for models that offer several. Providers with one behavior ignore it. */
  mode?: VideoRecreateMode | null;
  /** Ordered identity/style images, separate from the source video. */
  referenceImages?: readonly Uint8Array[];
  referenceAssetIds?: readonly string[];
  signal?: AbortSignal;
  /** Consistency entities contribute descriptors and reference images. */
  entities?: EntityReference[] | null;
  negativePrompt?: string | null;
  strength?: number | null;
  durationSeconds?: number | null;
  resolution?: string | null;
  seed?: number | null;
}

/** Extend the supplied video window, retaining it in the returned video. */
export interface ExtendVideoParams {
  model: VideoModel;
  prompt: string;
  mode: "start" | "end";
  /** Additional source seconds, not the total output duration. */
  durationSeconds: number;
  signal?: AbortSignal;
}

/**
 * Increase the resolution / detail of a video. The video-domain twin of
 * {@link UpscaleImageParams}: `scale` is a magnification factor and
 * `targetResolution` names a rung instead ("1080p", "2160p"). Endpoints take
 * one or the other, so a caller may set both and let the provider pick.
 */
export interface UpscaleVideoParams {
  model: VideoModel;
  /** Target magnification factor, e.g. 2 or 4. */
  scale?: number | null;
  /** Target output resolution, e.g. "1080p" — for endpoints that take a rung. */
  targetResolution?: string | null;
  /** Guidance for generative upscalers; pure ESRGAN-style models ignore it. */
  prompt?: string | null;
  /** 0-1 hint for how much new detail the model may invent. */
  creativity?: number | null;
  seed?: number | null;
  timeoutSeconds?: number | null;
  signal?: AbortSignal;
}

/**
 * Subject matting: cut the main subject out of a clip. The answer is a
 * grayscale mask video, white where the subject is, with the source's frame
 * timing, so a caller can read it back at the source's own clock.
 */
export interface MatteVideoParams {
  model: VideoModel;
  timeoutSeconds?: number | null;
  signal?: AbortSignal;
}

/**
 * Frame interpolation: synthesize intermediate frames so a clip plays at a
 * higher frame rate, or in slow motion at the same one. `targetFps` and
 * `factor` are alternatives — an endpoint declares one (`target_fps` on Topaz,
 * `recursive_interpolation_passes` on AMT) and ignores the other.
 */
export interface InterpolateVideoParams {
  model: VideoModel;
  /** Frames per second to interpolate up to. */
  targetFps?: number | null;
  /** Multiply the frame count by this instead of naming an fps. */
  factor?: number | null;
  seed?: number | null;
  timeoutSeconds?: number | null;
  signal?: AbortSignal;
}

/**
 * Outpaint a video: keep the source footage and generate new content in the
 * area the padding adds around it, consistently across frames. The video twin
 * of {@link OutpaintImageParams}.
 */
export interface OutpaintVideoParams {
  model: VideoModel;
  /** What belongs in the new area; blank lets the model continue the scene. */
  prompt?: string | null;
  entities?: EntityReference[] | null;
  negativePrompt?: string | null;
  padding?: OutpaintPadding | null;
  /**
   * Fraction of the source dimension to add on each padded side, for endpoints
   * that take one ratio plus per-side switches rather than pixel counts.
   */
  expandRatio?: number | null;
  /** Target canvas aspect ratio, for endpoints that expand to one. */
  aspectRatio?: string | null;
  resolution?: string | null;
  seed?: number | null;
  timeoutSeconds?: number | null;
  signal?: AbortSignal;
}

/**
 * Drive a face in a video (or still image) to match speech in an audio track.
 * The primary visual is passed positionally to `lipSync`; the `audio` bytes
 * ride along in the params.
 */
export interface LipSyncParams {
  /** MIME of the primary visual, defaults to video/mp4 for existing callers. */
  visualMimeType?: string;
  audioMimeType?: string;
  model: VideoModel;
  /** Encoded audio bytes (e.g. WAV/MP3) the mouth motion should follow. */
  audio: Uint8Array;
  seed?: number | null;
}

/**
 * Internal-only stream item carrying a session-continuity update. It is NOT a
 * wire message — the chat pipeline consumes it to persist the continuation
 * token onto the assistant message, and never forwards it to clients. A
 * provider emits one per turn once it has captured/refreshed its session.
 */
export interface ProviderSessionUpdate {
  type: "session";
  session: ProviderSession;
}

/**
 * A finalized conversation message produced during an agentic loop
 * ({@link BaseProvider.generateLoop}) — an assistant turn (text + tool calls) or
 * a tool result. The harness persists/collects these; live text still arrives
 * as {@link Chunk}s for incremental display. Not a wire message.
 */
export interface ProviderMessageEvent {
  type: "message";
  message: Message;
}

/**
 * Why an agentic loop ({@link BaseProvider.generateLoop}) stopped, when it was
 * not the model ending its turn. Yielded as the loop's final item, exactly
 * once, so a consumer can tell a budget stop from a finished answer — a silent
 * return reads identically to success and is a bug (invariant I-3).
 */
export interface ProviderStop {
  type: "stop";
  reason: "budget" | "deadline" | "iterations" | "aborted";
  /** Human-readable reason, naming the limit that was hit. */
  detail: string;
}

/**
 * The loop ended because the caller aborted it. One shared value so every
 * abort path — the base loop's and each override's — says the same thing.
 */
export const PROVIDER_STOP_ABORTED: ProviderStop = {
  type: "stop",
  reason: "aborted",
  detail: "the run was aborted"
};

export type ProviderStreamItem =
  | Chunk
  | ToolCall
  | ProviderSessionUpdate
  | ProviderMessageEvent
  | ProviderStop;

/**
 * Narrow a stream item to a {@link ProviderSessionUpdate}. `Chunk` carries
 * `type: "chunk"` and `ToolCall` has no `type`, so a `type === "session"` check
 * is unambiguous. Existing loops that only switch on chunk/tool-call ignore it.
 */
export function isProviderSessionUpdate(
  item: ProviderStreamItem
): item is ProviderSessionUpdate {
  return (
    typeof item === "object" &&
    item !== null &&
    "type" in item &&
    item.type === "session"
  );
}

/** Narrow a stream item to a {@link Chunk} carrying text content. */
export function isChunk(item: ProviderStreamItem): item is Chunk {
  return (
    typeof item === "object" &&
    item !== null &&
    "type" in item &&
    item.type === "chunk" &&
    "content" in item &&
    typeof item.content === "string"
  );
}

/**
 * Narrow a stream item to a {@link ToolCall}. It is the one member of the union
 * with no `type` discriminator, so it is identified by shape: `name` and `id`.
 */
export function isToolCall(item: ProviderStreamItem): item is ToolCall {
  return (
    typeof item === "object" &&
    item !== null &&
    "name" in item &&
    typeof item.name === "string" &&
    "id" in item
  );
}

/** Narrow a stream item to a {@link ProviderStop}. */
export function isProviderStop(item: ProviderStreamItem): item is ProviderStop {
  return (
    typeof item === "object" &&
    item !== null &&
    "type" in item &&
    item.type === "stop"
  );
}

/** Narrow a stream item to a {@link ProviderMessageEvent}. */
export function isProviderMessageEvent(
  item: ProviderStreamItem
): item is ProviderMessageEvent {
  return (
    typeof item === "object" &&
    item !== null &&
    "type" in item &&
    item.type === "message"
  );
}

export interface StreamingAudioChunk {
  samples: Int16Array;
  /** Sample rate in Hz. Defaults to 24000 when omitted. */
  sampleRate?: number;
}

/**
 * Returned by providers that produce fully-encoded audio (e.g. FLAC, WAV)
 * rather than raw PCM samples.
 */
export interface EncodedAudioResult {
  /** The seed the provider used, when it reports one. */
  seed?: number;
  /** Backend name and version, e.g. "acestep.cpp@07abf07". */
  backend?: string;
  /**
   * Provider facts a later call can send back in `providerOptions`, e.g.
   * `audio_codes` from `acestep` for an exact replay.
   */
  providerData?: Record<string, unknown>;
  data: Uint8Array;
  mimeType: string;
}

/**
 * Describes an AI **generation model** that produces 3D assets (e.g. Meshy's
 * `latest`, Rodin's `rodin-regular`). This is the model **used to generate**
 * a 3D asset, not the asset itself — the asset is represented by `Model3DRef`
 * elsewhere in the codebase.
 *
 * Mirrors the `<MediaType>Model` pattern (`ImageModel`, `VideoModel`,
 * `TTSModel`, `ASRModel`, `EmbeddingModel`).
 */
export interface Model3D {
  id: string;
  name: string;
  provider: ProviderId;
  /** Capability hints, e.g. `["text_to_3d"]`, `["image_to_3d"]`, or both. */
  supportedTasks?: string[];
  /** File formats the model can emit, e.g. `["glb", "obj", "fbx"]`. */
  outputFormats?: string[];
}

export interface TextTo3DParams {
  model: Model3D;
  prompt: string;
  negativePrompt?: string | null;
  artStyle?: string | null;
  outputFormat?: string;
  seed?: number | null;
  /** Per-call timeout. Providers translate this into max polling attempts. */
  timeoutSeconds?: number | null;
  /**
   * When `true`, providers that support a separate texture/refine pass will
   * run it after shape generation, embedding PBR textures into the output GLB.
   * Defaults to `undefined` (= no refine) to preserve backward compatibility.
   * Meshy text-to-3D supports this; Rodin and image-to-3D providers ignore it.
   */
  enableTextures?: boolean;
}

export interface ImageTo3DParams {
  model: Model3D;
  prompt?: string | null;
  outputFormat?: string;
  seed?: number | null;
  /** Per-call timeout. Providers translate this into max polling attempts. */
  timeoutSeconds?: number | null;
}
