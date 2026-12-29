// Re-exports from @nodetool-ai/protocol plus frontend-specific extensions.
// This file is a compatibility shim — new code should import from
// @nodetool-ai/protocol directly whenever possible.

import {
  Asset as ProtocolAsset,
  AssetList,
  AssetRef,
  ASRModel,
  RerankModel,
  AudioRef,
  CalendarEvent,
  Chunk,
  CollectionCreate,
  CollectionList,
  CollectionResponse,
  ColumnDef,
  CreateWorkflowVersionRequest,
  DataframeRef,
  Datetime,
  DocumentOp,
  DocumentRef,
  Edge,
  EdgeUpdate,
  EmbeddingModel,
  ErrorMessage,
  FileInfo,
  FolderRef,
  GenerationComplete,
  HuggingFaceModel,
  ImageModel,
  ImageRef,
  InferenceProvider,
  JobResponse,
  JobUpdate,
  LanguageModel,
  LLMCallUpdate,
  LogUpdate,
  Message as ProtocolMessage,
  MessageAudioContent,
  MessageDocumentContent,
  MessageImageContent,
  MessageTextContent,
  MessageVideoContent,
  Model3DRef,
  ModelPack,
  MusicModel,
  AudioToAudioModel,
  Node,
  NodeMetadata as BaseNodeMetadataFromProtocol,
  NodeProgress,
  NodeUpdate,
  Notification,
  ProviderCost,
  NPArray,
  OutputSlot,
  OutputUpdate,
  PlanningUpdate,
  PlotlyConfig,
  Prediction,
  Property,
  PropertyTypeMetadata,
  Provider,
  PROVIDER_IDS,
  ProviderInfo,
  RunJobRequest,
  SecretResponse,
  SettingWithValue,
  Step,
  StepResult,
  SVGElement,
  SystemStats,
  Task,
  TaskPlan,
  TaskUpdate,
  TodoItem,
  TodoUpdate,
  GenerationBatchUpdate,
  Thread,
  ToolCall,
  ToolCallUpdate,
  ToolResultUpdate,
  TTSModel,
  UnifiedModel as ProtocolUnifiedModel,
  VideoModel,
  VideoRef,
  Workflow,
  WorkflowGraph,
  WorkflowList,
  WorkflowRequest,
  WorkflowVersion,
  WorkflowVersionList,
  WorkflowVersionSaveType,
  WorkspaceResponse
} from "@nodetool-ai/protocol";

// ---------------------------------------------------------------------------
// Re-exports (alphabetical)
// ---------------------------------------------------------------------------

export type { AssetList };
export type { AssetRef };
export type { ASRModel };
export type { RerankModel };
export type { AudioRef };
export type { CalendarEvent };
export type { CollectionCreate };
export type { CollectionList };
export type { CollectionResponse };
export type { Chunk };
export type { ColumnDef };
export type { CreateWorkflowVersionRequest };
export type { DataframeRef, DocumentOp };
export type { Datetime };
export type { DocumentRef };
export type { Edge };
export type { EdgeUpdate };
export type { EmbeddingModel };
export type { ErrorMessage };
export type { FileInfo };
export type { FolderRef };
export type { GenerationComplete };
export type { HuggingFaceModel };
export type { ImageModel };
export type { ImageRef };
export type { InferenceProvider };
export type { JobUpdate };
export type { LanguageModel };
export type { LLMCallUpdate };
export type { LogUpdate };
/**
 * Chat permission mode (per-thread). Sent on every outgoing chat message.
 * - `plan`: read & propose only; actionable tools are blocked.
 * - `default`: reads run; actionable tools ask for approval first.
 * - `auto`: routine work runs unattended; a code action the agent declares
 *   high risk (deletes, publishes, spends) asks once before it runs.
 */
export type PermissionMode = "plan" | "default" | "auto";

/**
 * Frontend `Message` extends the protocol message with `permission_mode`,
 * which governs how the agent's gated tool calls are handled for the thread.
 */
export interface Message extends ProtocolMessage {
  permission_mode?: PermissionMode | null;
}
export type { MessageAudioContent };
export type { MessageImageContent };
export type { MessageTextContent };
export type { MessageVideoContent };
export type { Model3DRef };
export type { ModelPack };
export type { Node };
export type { NodeProgress };
export type { NodeUpdate };
export type { Notification };
export type { NPArray };
export type { OutputSlot };
export type { OutputUpdate };
export type { PlanningUpdate };
export type { PlotlyConfig };
export type { Prediction };
export type { Property };
export type { PropertyTypeMetadata };
export { PROVIDER_IDS };
export type { ProviderCost };
export type { ProviderInfo };
export type { RunJobRequest };
export type { SecretResponse };
export type { SettingWithValue };
export type { Step };
export type { StepResult };
export type { SVGElement };
export type { SystemStats };
export type { Task };
export type { TaskPlan };
export type { TaskUpdate };
export type { TodoItem };
export type { TodoUpdate };
export type { GenerationBatchUpdate };
export type { Thread };
export type { ToolCall };
export type { ToolCallUpdate };
export type { ToolResultUpdate };
export type { TTSModel };
export type { MusicModel };
export type { AudioToAudioModel };
export type { VideoModel };
export type { VideoRef };
export type { Workflow };
export type { WorkflowGraph };
export type { WorkflowList };
export type { WorkflowRequest };
export type { WorkflowVersion };
export type { WorkflowVersionList };
export type { WorkflowVersionSaveType };
export type { WorkspaceResponse };

// ---------------------------------------------------------------------------
// Aliases for backward compatibility
// ---------------------------------------------------------------------------

/** Alias for AudioRef */
export type Audio = AudioRef;
/** Alias for DocumentRef */
export type Document = DocumentRef;
/** Alias for ImageRef */
export type Image = ImageRef;
/** Alias for VideoRef */
export type Video = VideoRef;
/** Alias for JobResponse */
export type Job = JobResponse;
/** Alias for WorkflowGraph */
export type Graph = WorkflowGraph;
/** Shorthand for any string type name */
export type TypeName = string;

/** Re-export base metadata shape under its old name */
type BaseNodeMetadata = BaseNodeMetadataFromProtocol;

// ---------------------------------------------------------------------------
// Local overrides / extensions
// ---------------------------------------------------------------------------

/** Asset with the size field guaranteed present (used for sorting) */
export interface Asset extends ProtocolAsset {
  size?: number | null;
}

/** UnifiedModel — re-declared so we can tighten `type` to required if needed.
 *  Currently just mirrors the protocol shape. */
export interface UnifiedModel extends ProtocolUnifiedModel {}

/** Frontend-enriched node metadata (search info, runtime hints, etc.) */
/**
 * FAL.ai list price on generated FAL nodes — frontend-enriched shape adds
 * `source` (live vs. bundle vs. backend) and `checked_at` ISO timestamp on
 * top of the transport-only protocol shape.
 */
export interface FalUnitPricing {
  endpoint_id: string;
  unit_price: number;
  billing_unit: string;
  currency: string;
  source?: "live" | "bundle";
  checked_at?: string | null;
}

/** kie.ai list price on generated KIE nodes — frontend-enriched shape. */
export interface KieUnitPricing {
  model_id: string;
  unit_price: number;
  billing_unit: string;
  currency: "credits";
  usd_price?: number;
  tier_count?: number;
  pricing_url?: string;
  source?: "live" | "bundle";
  checked_at?: string | null;
}

export interface NodeMetadata extends BaseNodeMetadata {
  searchInfo?: {
    score?: number;
    /** Search pinned this node above the rest as a basic operation. */
    pinnedAsBasic?: boolean;
    matches?: Array<{
      key: string;
      value: string;
      indices: number[][];
    }>;
  };
  model_packs?: ModelPack[];
  the_model_info?: {
    cover_image_url?: string;
    [key: string]: unknown;
  };
  /**
   * Runtime packages this node depends on (e.g. "python", "yt-dlp", "ollama").
   * Populated by the backend from node metadata; used to show install prompts.
   */
  required_runtimes?: string[];
  /** FAL.ai unit pricing from generated TS nodes / metadata index. */
  fal_unit_pricing?: FalUnitPricing | null;
  /** kie.ai unit pricing from generated KIE nodes / metadata index. */
  kie_unit_pricing?: KieUnitPricing | null;
  /**
   * Marks a node as generative — its outputs should be auto-saved as assets
   * by the backend, and the UI uses this flag to auto-show the result preview
   * once the node completes. Set by generative providers (fal, kie, replicate,
   * elevenlabs, gemini, openai image/audio nodes, etc.).
   */
  auto_save_asset?: boolean;
  /**
   * Opt-in: re-running the node with identical inputs is safe. Absent means
   * unsafe, so the workflow supervisor withholds `retry` for it.
   */
  retry_safe?: boolean;
  /**
   * List properties that keep their static items when an edge feeds them:
   * the node receives the connected items followed by the static ones.
   */
  append_static_inputs?: string[];
  /**
   * Per-type cache lifetime for partial runs (seconds, or the `"forever"`
   * sentinel — never `Infinity`, which is not JSON-safe). Only consulted for
   * Computed nodes; unset / `0` means never reuse.
   */
  cache_ttl?: number | "forever";
}

/** TypeMetadata — re-declared locally because @nodetool-ai/protocol exports a
 *  class with the same name.  This is the JSON-serializable interface shape. */
export interface TypeMetadata {
  type: string;
  optional: boolean;
  values?: Array<string | number> | null;
  type_args: TypeMetadata[];
  type_name?: string | null;
}

/** Everything on a workflow except its graph */
export type WorkflowAttributes = Omit<Workflow, "graph">;

/** Discriminated union of all possible message content blocks */
export type MessageContent =
  | MessageTextContent
  | MessageImageContent
  | MessageVideoContent
  | MessageAudioContent
  | MessageDocumentContent;

// ---------------------------------------------------------------------------
// Frontend-only types
// ---------------------------------------------------------------------------

export interface AssetWithPath extends Asset {
  folder_name: string;
  folder_path: string;
  folder_id: string;
  /** From a search: the best passage that matched, when it was not the name. */
  match?: {
    field: "title" | "prompt" | "description" | "body" | "caption" | "transcript";
    snippet: string;
  } | null;
}

export interface AssetSearchResult {
  assets: AssetWithPath[];
  next_cursor?: string;
  total_count: number;
  is_global_search: boolean;
}

export interface ResourceChangeUpdate {
  type: "resource_change";
  event: "created" | "updated" | "deleted" | "ui_hint";
  resource_type: string;
  resource: {
    id: string;
    etag?: string;
    [key: string]: unknown;
  };
  /**
   * The per-merge-unit ops the write was made with, when the writer attached
   * them. A change without ops counts as a whole-document replacement for an
   * editor holding a dirty draft.
   */
  ops?: DocumentOp[];
  /** Editing instance id of the writer (for self-echo settlement). */
  writer_instance?: string;
  schema_version?: number;
  /** Monotonic integer revision produced by a live document transition. */
  revision?: number;
  /** Document revision immediately preceding this live transition. */
  base_revision?: number;
  /** Authoritative transition kind for remote undo/redo mirror classification. */
  transition_type?: "apply" | "undo" | "redo" | "legacy_save";
  /** Originating 32-hex mutation id for optimistic self-echo settlement. */
  mutation_id?: string;
  /** Structured incremental document delta emitted on live transitions. */
  delta?: Record<string, unknown>;
  /** True when delta exceeded cap and clients must catch up via getDeltasSince / getSnapshot. */
  delta_omitted?: boolean;
  /** Authoritative undo/redo stack summary after this transition. */
  history?: {
    canUndo: boolean;
    canRedo: boolean;
    undoLabel: string;
    redoLabel: string;
    undoDepth: number;
    redoDepth: number;
    topUndoSeq?: number;
    topRedoSeq?: number;
    topUndoMutationId?: string;
    topRedoMutationId?: string;
  };
  /** Ephemeral advisory UI hint (never persisted or buffered in Feed::m_ring). */
  ui_hint?: {
    hintType: "focus_nodes" | "timeline_seek" | "switch_tab";
    payload: Record<string, unknown>;
  };
}

// ---------------------------------------------------------------------------
// Model property value types (frontend property onChange shapes)
// ---------------------------------------------------------------------------

export interface LlamaModelValue {
  type: "llama_model";
  repo_id: string;
}

export interface LanguageModelValue {
  type: "language_model";
  id: string;
  provider: Provider;
  name: string;
}

export interface ImageModelValue {
  type: "image_model";
  id: string;
  provider: Provider;
  name: string;
  path: string;
  aspectRatios?: string[];
  resolutions?: string[];
}

export interface VideoModelValue {
  type: "video_model";
  id: string;
  provider: Provider;
  name: string;
  supported_tasks?: string[];
}

export interface TTSModelValue {
  type: "tts_model";
  id: string;
  provider: Provider;
  name: string;
  voices: string[];
  selected_voice: string;
  capabilities?: string[];
  languages?: string[];
  sample_rate?: number | null;
  requires_reference_text?: boolean;
}

export interface MusicModelValue {
  type: "music_model";
  id: string;
  provider: Provider;
  name: string;
}

export interface AudioToAudioModelValue {
  type: "audio_to_audio_model";
  id: string;
  provider: Provider;
  name: string;
}

export interface HuggingFaceModelValue {
  type: string;
  repo_id: string;
  // Nullable so callers can emit msgpack `nil` for a missing path. Passing
  // `undefined` makes msgpackr encode the field as ExtType(0), which the
  // Python backend rejects. See PR #4429 / issue #3946.
  path?: string | null;
}

export type HuggingFaceModelValueInput = HuggingFaceModelValue & {
  id?: string;
  provider?: string;
  name?: string;
};

export interface Model3DModelValue {
  type: "model_3d_model";
  id: string;
  provider?: string;
  name: string;
}

export type InferenceProviderModelValue =
  | { type: "inference_provider_automatic_speech_recognition_model"; provider: InferenceProvider; model_id: string }
  | { type: "inference_provider_audio_classification_model"; provider: InferenceProvider; model_id: string }
  | { type: "inference_provider_image_classification_model"; provider: InferenceProvider; model_id: string }
  | { type: "inference_provider_image_segmentation_model"; provider: InferenceProvider; model_id: string }
  | { type: "inference_provider_image_to_image_model"; provider: InferenceProvider; model_id: string }
  | { type: "inference_provider_summarization_model"; provider: InferenceProvider; model_id: string }
  | { type: "inference_provider_text_classification_model"; provider: InferenceProvider; model_id: string }
  | { type: "inference_provider_text_generation_model"; provider: InferenceProvider; model_id: string }
  | { type: "inference_provider_text_to_audio_model"; provider: InferenceProvider; model_id: string }
  | { type: "inference_provider_text_to_image_model"; provider: InferenceProvider; model_id: string }
  | { type: "inference_provider_text_to_speech_model"; provider: InferenceProvider; model_id: string }
  | { type: "inference_provider_text_to_text_model"; provider: InferenceProvider; model_id: string }
  | { type: "inference_provider_translation_model"; provider: InferenceProvider; model_id: string };
