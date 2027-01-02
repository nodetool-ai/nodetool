/**
 * @nodetool-ai/runtime – Public API
 */

export { sniffImageMime, extForImageMime } from "./providers/image-mime.js";
export { sniffAudioMime } from "./providers/audio-mime.js";
export {
  ELEVENLABS_DEFAULT_VOICE,
  ELEVENLABS_VOICE_ID_MAP,
  ELEVENLABS_VOICE_NAMES,
  isElevenLabsVoiceName,
  resolveElevenLabsVoiceId
} from "./providers/elevenlabs-voices.js";

export {
  ProcessingContext,
  ACTIVE_MODEL_CONTEXT_KEY,
  type ActiveModelSelection,
  MemoryCache,
  resolveWorkspacePath,
  setDefaultModelInterfaces,
  getDefaultModelInterfaces,
  mediaResolverFor,
  type AssetOutputMode,
  type CacheAdapter,
  type AssetInfoEntry,
  type FolderAssetEntry,
  type ProcessingContextModelInterfaces,
  type EntityUpsertArgs,
  type GenerationRequest,
  type GenerationResult,
  type GenerationRunOptions,
  type GenerationLifecycleHooks,
  type GenerationOutputAsset,
  GenerationAlreadyAcceptedError,
  type InjectedTool,
  type NodeContext,
  type RuntimeNodeContext,
  type RuntimeNodeContextTypes,
  type StorageAdapter,
  type StorageEntry,
  type StorageListResult,
  type StorageStat
} from "./context.js";
// The durable generation, asset-source and timeline types of the store port.
export type {
  AssetFromFileParams,
  AssetFromStreamParams,
  AssetSourceParams,
  ConditionalRowWrite,
  ConditionalWrite,
  DocumentChangeOp,
  DueGenerationAttempt,
  AssetBytesEntry,
  GenerationAcceptance,
  GenerationAcceptInput,
  GenerationAttachmentChange,
  GenerationAttachmentRecord,
  GenerationAttachmentStatus,
  GenerationAttemptRecord,
  GenerationAttemptTransition,
  GenerationLeaseFence,
  GenerationOutputRecord,
  GenerationOutputState,
  GenerationOutputStatus,
  GenerationProviderStatus,
  GenerationCostColumns,
  GenerationRecord,
  GenerationRecordCreate,
  GenerationRecordExpect,
  GenerationRecordUpdate,
  GenerationSubmissionStatus,
  GenerationTransition,
  StagedAssetImport,
  StagedAssetImportResult,
  TimelineDocumentRevision,
  TimelineSaveResult,
  WriteRefusal
} from "@nodetool-ai/runtime-core";

// The run's workspace, as an interface over any storage backend. Importing
// `storage-workspace.js` here also installs the factory ProcessingContext uses
// to build a workspace from a plain `workspaceDir`.
export {
  WorkspacePathError,
  WorkspaceNotLocalError,
  WorkspaceReservedPathError,
  RESERVED_WORKSPACE_DIR,
  NestedFolders,
  WorkspaceFolderCheckError,
  isReservedWorkspaceKey,
  observeWorkspace,
  getProjectFolderResolver,
  setProjectFolderResolver,
  type ProjectFolderResolution,
  type ProjectFolderResolver,
  type Workspace,
  type WorkspaceChange,
  type WorkspaceEntry,
  type WorkspaceStat
} from "./workspace.js";
export {
  StorageWorkspace,
  assertLocalPathIsOwn,
  createWorkspace,
  createLocalWorkspace
} from "./storage-workspace.js";
export {
  HostError,
  isHostError,
  createContextHost,
  createFakeHost,
  createHostChangeEmitter,
  notGrantedError,
  unservedWatch,
  type AppendOnlyCollection,
  type AssetPut,
  type AssetQuery,
  type AssetRow,
  type AssetUpdateMeta,
  type Collection,
  type CollectionChange,
  type EntityCreate,
  type EntityPatch,
  type EntityQuery,
  type EntityRow,
  type FakeExecHandler,
  type FakeFetchHandler,
  type FakeHostOptions,
  type Host,
  type HostBackend,
  type HostChangeEmitter,
  type HostDb,
  type HostErrorCode,
  type HostExecOptions,
  type HostExecResult,
  type HostFetchAuth,
  type HostFetchInit,
  type HostFileRoot,
  type HostIo,
  type HostSecrets,
  type HostStorage,
  type HostWatchOptions,
  type ImageDocumentCreate,
  type ImageDocumentPatch,
  type ImageDocumentQuery,
  type ImageDocumentRow,
  type JobQuery,
  type JobRow,
  type MessageCreate,
  type MessageQuery,
  type MessageRow,
  type Page,
  type ProjectCreate,
  type ProjectPatch,
  type ProjectQuery,
  type ProjectRow,
  type ReadOnlyCollection,
  type ScriptCreate,
  type ScriptPatch,
  type ScriptQuery,
  type ScriptRow,
  type SettingQuery,
  type SettingRow,
  type StoryboardCreate,
  type StoryboardPatch,
  type StoryboardQuery,
  type StoryboardRow,
  type ThreadCreate,
  type ThreadPatch,
  type ThreadQuery,
  type ThreadRow,
  type TimelineSequenceCreate,
  type TimelineSequencePatch,
  type TimelineSequenceQuery,
  type TimelineSequenceRow,
  type WorkflowCreate,
  type WorkflowPatch,
  type WorkflowQuery,
  type WorkflowRow
} from "@nodetool-ai/runtime-core";
export { PrefixedStorageAdapter } from "./prefixed-storage-adapter.js";
export {
  ensureRunFile,
  runWorkspaceIsProjectFolder,
  saveRunFileAsset,
  type RunFileAssetContext,
  type SavedRunFile
} from "./run-file-asset.js";
export {
  publishModelLoad,
  subscribeModelLoads,
  activeModelLoads,
  resetModelLoadsForTesting,
  type ModelLoadPhase,
  type ModelLoadUpdate,
  type ModelLoadListener
} from "./model-load-events.js";
export type { SandboxModuleCatalog } from "./sandbox-module-catalog.js";
export {
  getProcessSandboxModuleCatalog,
  refuseSandboxDelivery,
  setProcessSandboxModuleCatalog
} from "./sandbox-module-catalog.js";
export {
  AgentMemory,
  memoryKeys,
  type MemoryEntry,
  type MemoryFilter,
  type MemoryKind,
  type MemoryListener
} from "./agent-memory.js";

export * from "./providers/index.js";
export {
  initTelemetry,
  shutdownTelemetry,
  getTracer,
  type TelemetryOptions
} from "./telemetry.js";
export {
  spanToRecord,
  JsonlFileSpanExporter,
  StdoutSpanExporter,
  type TraceRecord,
  type StdoutFormat
} from "./trace-exporters.js";
export {
  withAgentSpan,
  withAgentSpanGen,
  withSpan,
  withWorkflowSpan,
  withNodeSpan,
  withSpanGen,
  withTaskSpan,
  setLastUsage,
  consumeLastUsage,
  peekLastUsage,
  createUsageSlot,
  type AgentSpanKind,
  type LlmUsage,
  type TaskKind
} from "./tracing-helpers.js";
export {
  RecoverableNodeError,
  isRecoverableNodeError
} from "./recoverable-node-error.js";
export {
  createInvocationAccount,
  inInvocationAccount,
  recordInvocationCost,
  recordInvocationAsset,
  currentInvocationAccount,
  type InvocationAccount
} from "./invocation-account.js";
export {
  recordGenerationReceipt,
  recordGenerationProviderResult,
  prepareGenerationSubmissionAsync,
  recordGenerationReceiptAsync,
  recordGenerationBindingAsync,
  runWithGenerationReceipt,
  currentGenerationReceipt,
  currentGenerationProviderRequestOptions,
  currentGenerationMediaSink,
  isAuthoritativeProviderTerminalError,
  isSubmissionUnknownError,
  attachGenerationOutputs,
  getAttachedGenerationOutputs,
  extractAttemptProviderResults,
  GenerationScopeError,
  type AttachedGenerationOutput,
  type AttemptProviderResultsEnvelope,
  type RecordedProviderResult,
  type GenerationReceiptScopeOptions,
  type GenerationProviderRequestOptions
} from "./generation-receipt.js";
export {
  streamedMediaMarker,
  streamedMediaOf,
  type GenerationMediaSink,
  type StreamedMedia,
  type StreamedMediaSlot
} from "./streamed-media.js";
export {
  downloadResultBytes,
  downloadResultMedia,
  MAX_RESULT_DOWNLOAD_BYTES
} from "./providers/result-download.js";
export {
  HIGGSFIELD_BASE,
  HiggsfieldApiError,
  higgsfieldSubmit,
  higgsfieldGetStatus,
  higgsfieldGetStatusByRequestId,
  higgsfieldAwaitResult,
  higgsfieldCancel,
  higgsfieldCancelByRequestId,
  higgsfieldEstimate,
  higgsfieldCreateUploadUrl,
  higgsfieldUploadMedia,
  higgsfieldOutputUrls,
  higgsfieldDownloadResult
} from "./providers/higgsfield-transport.js";
export type {
  HiggsfieldCredentials,
  HiggsfieldStatus,
  HiggsfieldSubmission,
  HiggsfieldUpload,
  HiggsfieldEstimate
} from "./providers/higgsfield-transport.js";
export {
  generationRegistry,
  generationDeliveryOf,
  type GenerationOutcome,
  type GenerationDelivery,
  type CompletedGeneration
} from "./generation-registry.js";
export { redactGenerationParams } from "./redact-params.js";
export {
  CostCappedTurnBudget,
  CompositeTurnBudget,
  createRunBudget,
  createDeadline,
  createSemaphore,
  createCounter,
  isRunBudget,
  budgetFromContext,
  RUN_BUDGET_CONTEXT_KEY,
  BUDGET_EXHAUSTION_KINDS,
  TURN_REFUSALS,
  type TurnBudget,
  type TurnReservation,
  type TurnReservationHandle,
  type CostCappedTurnBudgetOptions,
  type CompositeTurnBudgetOptions,
  type CreateRunBudgetOptions,
  type RunBudget,
  type RunTurnBudget,
  type BudgetExhaustion,
  type BudgetExhaustionKind,
  type TurnRefusal,
  type Deadline,
  type Semaphore,
  type Release,
  type Counter
} from "./turn-budget.js";
export { packContext, type PackedContext } from "./context-packer.js";
export { resolveEntities, type EntityLibraryContext } from "./entities.js";
// Public API re-export — the source of truth lives in @nodetool-ai/protocol
export {
  isZodSchema,
  parseWithTypeCoercion,
  zodToJsonSchema,
  type JsonSchema,
  type ZodOrJsonSchema
} from "@nodetool-ai/protocol/zod-schema";
export { VariableChannel } from "./variable-channel.js";
export {
  countTokens,
  truncateToTokens,
  estimateMessageTokens,
  withEstimateMargin,
  ESTIMATE_SAFETY_MARGIN
} from "./token-counter.js";
export {
  PythonStdioBridge,
  type PythonBridgeOptions,
  type PythonNodeMetadata,
  type ExecuteResult,
  type ProgressEvent,
  type PythonWorkerLoadError,
  type PythonWorkerStatus
} from "./python-stdio-bridge.js";
import { PythonBridgeBase } from "./python-bridge-base.js";
export { PythonBridgeBase };
export type {
  UnifiedModelLike,
  ExecuteIdentity,
  JobBoundary,
  PythonJobLifecycle,
  ModelEvictRequest,
  ModelEvictResult,
  ModelDownloadRequest,
  ModelDownloadUpdate,
  ComfyStatusInfo,
  ComfyEvent,
  ComfyExecuteOptions,
  ComfyExecuteResult,
  ComfyModelDownloadRequest,
  ComfyModelDownloadUpdate,
  ComfyModelInfo,
  BlenderExecuteJob,
  BlenderStatusInfo,
  BlenderEvent,
  BlenderExecuteOptions,
  BlenderExecuteResult
} from "./python-bridge-types.js";
export {
  WebsocketPythonBridge,
  type WebsocketPythonBridgeOptions
} from "./python-websocket-bridge.js";
export {
  createPythonBridge,
  onPythonBridgeCreated
} from "./python-bridge-factory.js";
export type { PythonBridgeObserver } from "./python-bridge-factory.js";
export {
  encodeFrame,
  FrameDecoder,
  FrameSizeError,
  DEFAULT_MAX_BRIDGE_FRAME_SIZE,
  type FrameDecoderOptions
} from "./python-bridge-framing.js";
export { SwappableBridge } from "./swappable-python-bridge.js";
/**
 * Transport-agnostic public handle for a Python worker bridge. An interface
 * (not the concrete base) so both the stdio/WebSocket bridges and the
 * {@link SwappableBridge} wrapper satisfy it — consumers hold one stable
 * reference whose behavior follows the active worker.
 */
export type { PythonBridge } from "./python-bridge-types.js";
// Public API re-export — the source of truth lives in @nodetool-ai/protocol
// so the Electron main bundle (which can't pull in the runtime barrel) and
// any other thin consumer can read these constants without dragging the
// providers in. Internal callers should import from protocol directly.
export {
  BRIDGE_PROTOCOL_VERSION,
  MIN_NODETOOL_CORE_VERSION
} from "@nodetool-ai/protocol/bridge-protocol";
export {
  loadSharpOrThrow,
  encodeRawRgbaToPng,
  encodeRawImageRef,
  extractImageRegion,
  rasterizeSvg,
  rasterizeSvgInput,
  SVG_GENERATION_SIDE
} from "./image-codec.js";
export type { ImageRegion } from "./image-codec.js";
export { loadCanvas } from "./canvas-codec.js";
export { PythonNodeExecutor } from "./python-node-executor.js";
export {
  connectPythonBridgeForGraph,
  resolvePythonNodeExecutor
} from "./python-graph-resolver.js";
export { loadMediaRefBytes, type MediaRefValue, type MediaRefContext, type MediaRefByteOptions } from "./media-ref-bytes.js";
export {
  openNodeWebSocket,
  type ProviderWebSocket,
  type ProviderWebSocketRequest
} from "./providers/openai-provider.js";
export { loadMediaModule } from "./media-loader.js";
export {
  IMAGE_EDIT_TASK,
  imageModelSupportsTask,
  imageModelTasks,
  isImageEditModel
} from "./image-model-tasks.js";
export {
  fetchExternalMedia,
  privateMediaFetchAllowed,
  readBoundedResponseBytes
} from "./external-media-fetch.js";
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
  stripAssetRefs,
  mapPromptAssetsToInputs,
  type AssetMediaKind,
  type PromptAssetRef,
  type TextAssetRef,
  type PromptAssetTextField,
  type PromptAssetInputField,
  type InjectedAssetRef,
  type EntityRefResolver,
  type ExpandedEntityPrompt
} from "./prompt-asset-refs.js";
export { logPythonWorkerStderr } from "./python-worker-stderr.js";
export {
  type NodeExecutor,
  type StreamingInputs,
  type StreamingOutputs,
  type MessageEnvelopeLike,
  type TriggerEvent
} from "./node-executor.js";
export {
  createFakeContext,
  stubGlobalFetch,
  type FakeContextHandle,
  type FakeContextOptions
} from "./testing.js";
export { executeComfy, uploadComfyFile } from "./comfy-executor.js";
export { executeBlender, BlenderExecutorError } from "./blender-executor.js";
export type {
  BlenderWorkerJob,
  BlenderExecutorOptions,
  BlenderExecutorStats,
  BlenderExecutorResult
} from "./blender-executor.js";
export type {
  ComfyExecutorResult,
  ComfyImage,
  ComfyFileOutput,
  ComfyNodeOutputs,
  ComfyProgressEvent,
  ComfyExecutionHandle
} from "./comfy-executor.js";
export {
  runHostBinary,
  HostBinaryMissingError,
  MAX_CAPTURED_BYTES,
  MAX_ARTIFACT_BYTES,
  maxConcurrentHostBinaries,
  withTimelineRenderSlot,
  mimeFromFilename,
  clampTimeoutSeconds,
  type HostBinaryResult,
  type RunHostBinaryOptions
} from "./host-binaries.js";
export { DEFAULT_YT_DLP_FORMAT, selectedYtDlpFormats, splitYtDlpFormat } from "./yt-dlp-format.js";
export { RECOMMENDED_MODELS } from "./recommended-models.js";
export type { RecommendedUnifiedModel } from "./recommended-models.js";
export {
  clearProviderCache,
  getProviderCacheVersion
} from "./provider-cache.js";
export {
  registerCostReconciler,
  getCostReconciler
} from "./cost-reconciler.js";
export type {
  CostReconciler,
  CostReconcileInput,
  ReconciledCost
} from "./cost-reconciler.js";
export * from "./google/index.js";
export {
  EXTERNAL_MCP_CONTEXT_KEY,
  currentBoundMcpServer,
  externalMcpAccessFor,
  runWithBoundMcpServer,
  setExternalMcpResolver
} from "./external-mcp-access.js";
export type {
  ExternalMcpAccess,
  ExternalMcpCallResult,
  ExternalMcpResolver,
  ExternalMcpServerInfo,
  ExternalMcpToolInfo
} from "./external-mcp-access.js";
export {
  ACCOUNT_SPEND_LOCAL_ABORT_NOTE,
  APPROVAL_DECISIONS,
  AccountSpendDeniedError,
  MCP_GENERATION_RULE_PREFIX,
  PERMISSION_GATE_CONTEXT_KEY,
  decidePermission,
  enforceAccountSpendPolicy,
  formatAccountSpendNotice,
  grantsStandingApproval,
  recordStandingApproval,
  headlessDenialReason,
  headlessGate,
  isApprovingDecision,
  isPreapproved,
  mcpGenerationRuleKey
} from "./permission-gate.js";
export type {
  AccountSpendDenialCode,
  AccountSpendNotice,
  AccountSpendPolicyInput,
  AccountSpendSurface,
  ApprovalDecision,
  ApprovalRequest,
  PermissionCategory,
  PermissionDecision,
  PermissionGateAction,
  PermissionGateClock,
  PermissionGateOptions,
  PermissionGateVerdict,
  PermissionMode,
  RequestApproval
} from "./permission-gate.js";

export { inAppRunCostAccount } from "./run-context.js";
export type { AppRunContext, AppRunCostAccount, AppRunDocumentRef } from "./run-context.js";

export { flushTelemetry } from "./telemetry.js";
export { configureRunTraceStore } from "./run-trace-processor.js";
export type { RunTraceStore, RunTraceWrite, TraceSanitizerOptions, TraceIncompleteReason } from "./run-trace-processor.js";
export { withRunTrace, getRunTraceScope, recordRunTraceSecret, markTraceContentTruncated, suppressRunTraceContent, recordTraceEvent } from "./run-trace-context.js";
export type { RunTraceScope } from "./run-trace-context.js";
export { stringifyTraceContent } from "./run-trace-serialization.js";

export { getProviderStreamTrace } from "./providers/loop-tracing.js";

export {
  StreamableHttpMcpClient,
  McpAuthError,
  McpToolError,
  type McpToolDefinition,
  type McpToolResult,
  type StreamableHttpMcpClientOptions
} from "./providers/mcp-http-client.js";
export { MINIMAX_H3_IMAGE_MODELS, minimaxImageData } from "./providers/minimax-image.js";
