export {
  CostType,
  CostCalculator,
  calculateChatCost,
  calculateEmbeddingCost,
  calculateSpeechCost,
  calculateWhisperCost,
  calculateImageCost
} from "./cost-calculator.js";
export type { PricingTier, UsageInfo } from "./cost-calculator.js";
export { OLLAMA_DEFAULT_URL, LMSTUDIO_DEFAULT_URL } from "./defaults.js";
export {
  IMAGE_MIME_TO_EXT,
  SVG_MIME,
  sniffImageMime,
  isSvgBytes,
  detectImageMime,
  bytesToImageDataUri,
  extForImageMime
} from "./image-mime.js";
export { sniffAudioMime, sniffAudioMimeOrNull } from "./audio-mime.js";
export {
  VIDEO_TO_AUDIO_TASK,
  VideoToAudioRequest,
  requestVideoToAudio
} from "./video-to-audio.js";
export type { VideoToAudioParams } from "./video-to-audio.js";
export { sniffVideoMime, sniffVideoMimeOrNull } from "./video-mime.js";
export { sniffMedia, sniffMediaMime, MEDIA_KINDS } from "./media-mime.js";
export type { MediaKind } from "./media-mime.js";
export { probeVideoDurationSeconds } from "./video-frames.js";
export { manifestLoadFailures, type ManifestLoadFailure } from "./manifest-models.js";
export { mp4DurationSeconds } from "./video-duration.js";
import { OLLAMA_DEFAULT_URL, LMSTUDIO_DEFAULT_URL } from "./defaults.js";
import { AnthropicProvider } from "./anthropic-provider.js";
import { ClaudeAgentProvider } from "./claude-agent-provider.js";
import { AntigravityProvider } from "./antigravity-provider.js";
import { CopilotProvider } from "./copilot-provider.js";
import { DreaminaProvider } from "./dreamina-provider.js";
import { ChatGPTProvider } from "./chatgpt-provider.js";
import { GeminiWebProvider } from "./gemini-web-provider.js";
import { GoogleFlowProvider } from "./google-flow-provider.js";
import { GeminiProvider } from "./gemini-provider.js";
import { GeminiVertexProvider } from "./gemini-vertex-provider.js";
import { LlamaProvider } from "./llama-provider.js";
import { NodeLlamaCppProvider } from "./node-llama-cpp-provider.js";
import { StableDiffusionCppProvider } from "./sdcpp-provider.js";
import { AceStepProvider } from "./acestep-provider.js";
import { Wan2GPProvider } from "./wan2gp-provider.js";
import { OpenAIProvider } from "./openai-provider.js";
import { CodexProvider } from "./codex-provider.js";
import { OllamaProvider } from "./ollama-provider.js";
import { GroqProvider } from "./groq-provider.js";
import { MinimaxProvider } from "./minimax-provider.js";
import { MistralProvider } from "./mistral-provider.js";
import { MoonshotProvider } from "./moonshot-provider.js";
import { ZaiProvider } from "./zai-provider.js";
import { SarvamProvider } from "./sarvam-provider.js";
import { OpenRouterProvider } from "./openrouter-provider.js";
import { RequestyProvider } from "./requesty-provider.js";
import { OpperProvider } from "./opper-provider.js";
import { CheaperInferenceProvider } from "./cheaperinference-provider.js";
import { APIRouteProvider } from "./api-route-provider.js";
import { RuncrateProvider } from "./runcrate-provider.js";
import { StandardComputeProvider } from "./standardcompute-provider.js";
import { UberLLMProvider } from "./uberllm-provider.js";
import { MorseProvider } from "./morse-provider.js";
import { TogetherProvider } from "./together-provider.js";
import {
  BYTEPLUS_DEFAULT_BASE_URL,
  BytePlusProvider
} from "./byteplus-provider.js";
import { AlibabaProvider } from "./alibaba-provider.js";
import { CerebrasProvider } from "./cerebras-provider.js";
import { EvolinkProvider } from "./evolink-provider.js";
import { GMIProvider } from "./gmi-provider.js";
import { MetaProvider } from "./meta-provider.js";
import { DeepSeekProvider } from "./deepseek-provider.js";
import { AzureOpenAIProvider } from "./azure-openai-provider.js";
import { BedrockProvider } from "./bedrock-provider.js";
import { XAIProvider } from "./xai-provider.js";
import { LMStudioProvider } from "./lmstudio-provider.js";
import { VLLMProvider } from "./vllm-provider.js";
import { CustomOpenAIProvider } from "./custom-openai-provider.js";
import { HuggingFaceProvider } from "./huggingface-provider.js";
import { PythonProvider } from "./python-provider.js";
import { ReplicateProvider } from "./replicate-provider.js";
import { FalProvider } from "./fal-provider.js";
import { NodetoolProvider } from "./nodetool-provider.js";
import { KieProvider } from "./kie-provider.js";
import { ComfyCloudProvider } from "./comfy-cloud-provider.js";
import { ComfyProvider, COMFY_PROVIDER_ID } from "./comfy-provider.js";
import { BrowserProvider, BROWSER_PROVIDER_ID } from "./browser-provider.js";
import { ElevenLabsProvider } from "./elevenlabs-provider.js";
import { DeepgramProvider } from "./deepgram-provider.js";
import { AssemblyAIProvider } from "./assemblyai-provider.js";
import { TopazProvider } from "./topaz-provider.js";
import { ReveProvider } from "./reve-provider.js";
import { AtlasCloudProvider } from "./atlascloud-provider.js";
import { AkiProvider } from "./aki-provider.js";
import { MeshyProvider } from "./meshy-provider.js";
import { RodinProvider } from "./rodin-provider.js";
import { CohereProvider } from "./cohere-provider.js";
import { VoyageProvider } from "./voyage-provider.js";
import { JinaProvider } from "./jina-provider.js";
import { AssetFeedProvider } from "./assetfeed-provider.js";
import { FakeProvider } from "./fake-provider.js";
import { HiggsfieldProvider } from "./higgsfield-provider.js";
import { UseapiProvider } from "./useapi-provider.js";
import { VgenvProvider } from "./vgenv-provider.js";
import { ToapisProvider } from "./toapis-provider.js";
import { KlingProvider } from "./kling-provider.js";
import { BflProvider } from "./bfl-provider.js";
import { GikyProvider } from "./giky-provider.js";
export {
  BaseProvider,
  estimatePromptTokens,
  splitToolResultImages
} from "./base-provider.js";
export {
  FAL_PROVIDER_ID,
  FAL_QUEUE_ORIGIN,
  FAL_QUEUE_STATES,
  createFalQueueOperations,
  decodeFalQueueResult,
  falSubmitAndWait,
  type FalQueueOperations,
  type FalQueueOperationsOptions,
  type FalQueueResult,
  type FalQueueState,
  type FalQueueSubmission,
  type FalQueueSubmitInput
} from "./fal-queue.js";
export type {
  ProviderQueueAdapter,
  ProviderQueueBinding,
  ProviderQueueObservation,
  ProviderQueueState,
  ProviderQueueSubmission,
  ProviderQueueWaitOptions
} from "./provider-queue.js";
export { ProviderQueueTerminalError } from "./provider-queue.js";
export {
  anthropicContextExceeded,
  geminiContextExceeded,
  openAIContextExceeded,
  type ContextExceededSignal
} from "./context-exceeded.js";
export {
  CONTEXT_WINDOW_FALLBACK,
  MODELS_DEV_URL,
  modelsDevContextWindow,
  resetModelsDevCache,
  resolveContextWindow,
  type ContextWindow,
  type ContextWindowSource
} from "./context-window.js";
export {
  annotateGroqRequestFailure,
  estimateGroqRequestTokens,
  groqRequestFailureMessage,
  groqRequestFailureDiagnostic,
  type GroqRequestFailureDiagnostic,
  type GroqRequestFailureKind,
  type GroqRequestTokenEstimate
} from "./groq-request.js";
export {
  generateStructured,
  extractJson,
  messageText
} from "./structured-output.js";
export type { StructuredCallArgs } from "./structured-output.js";
export {
  PROBE_MANIFEST,
  probeProviders,
  formatProbeReport,
  runProbes,
  redactText,
  summarizeShape,
  SHAPE_LITERAL_KEYS
} from "./contract/index.js";
export type {
  LiveProbeSpec,
  ProbeManifestEntry,
  ProbeProvider,
  ProbeReport,
  ProbeResult,
  ProbeStatus,
  RunProbesOptions
} from "./contract/index.js";
export type {
  EmbeddingImage,
  EndpointCallRequest,
  EndpointCallResult,
  EndpointProgress,
  MediaUpload,
  ProviderCapability,
  ProviderUsageTotals
} from "./base-provider.js";
export {
  ProviderGenerationsUnsupportedError,
  isProviderGenerationsUnsupported,
  providerGeneration
} from "./provider-generations.js";
export {
  FalPlatformAuthError,
  falBillingEvent,
  falListGenerations,
  falGetGeneration,
  falRequestCost
} from "./fal-generations.js";
export type { FalGenerationsOptions } from "./fal-generations.js";
export type {
  ProviderGeneration,
  ProviderGenerationLookup,
  ProviderGenerationPage,
  ProviderGenerationQuery,
  ProviderGenerationStatus
} from "./provider-generations.js";
export {
  CORE_TOOL_NAMES,
  DISCOVERY_TOOL_NAMES,
  DIRECT_TOOL_NAMES,
  SDK_NATIVE_TOOL_REPLACEMENTS,
  SDK_NATIVE_WORKSPACE_SCOPED,
  sdkNativeReplacements
} from "./core-tools.js";
export {
  isBlockedIpLiteral,
  isSafePublicHttpsUrl,
  assertSafePublicHttpsUrl,
  safeFetch
} from "./safe-url.js";
export {
  RETRYABLE_STATUS,
  MAX_BACKOFF_MS,
  TERMINAL_SUCCESS_STATES,
  TERMINAL_FAILURE_STATES,
  sleep,
  retryAfterMs,
  fetchWithRetry,
  pollUntilTerminal,
  imageRefFromBytes,
  ATLAS_BASE,
  ATLAS_WEBHOOK_PATH,
  ATLAS_WEBHOOK_MAX_URL_LENGTH,
  ATLAS_WEBHOOK_RECONCILE_INTERVAL_MS,
  SUBMIT_PATH,
  pollPath,
  atlasDownload,
  atlasSubmit,
  atlasPoll,
  atlasAwaitResult,
  atlasWebhookUrl,
  AtlasPollBudgetExhausted,
  pickOutputUrl
} from "./provider-transport.js";
export type {
  FetchWithRetryOptions,
  PollUntilTerminalOptions,
  EncodedImageRef,
  AtlasModality,
  AtlasPollResult,
  AtlasPollOptions
} from "./provider-transport.js";
export { AnthropicProvider };
export { HiggsfieldProvider };
export { UseapiProvider };
export { VgenvProvider };
export { ToapisProvider };
export { ClaudeAgentProvider };
export { AntigravityProvider };
export { CopilotProvider };
export { DreaminaProvider, setDreaminaPageRunner, type DreaminaPageRunner } from "./dreamina-provider.js";
export { ChatGPTProvider, setChatGPTTab } from "./chatgpt-provider.js";
export { GeminiWebProvider, setGeminiWebTab } from "./gemini-web-provider.js";
export { GoogleFlowProvider, setGoogleFlowTab } from "./google-flow-provider.js";
export { GOOGLE_FLOW_IMAGE_MODELS, GOOGLE_FLOW_VIDEO_MODELS } from "./google-flow-models.js";
export { GeminiVertexProvider } from "./gemini-vertex-provider.js";
export {
  ToolCallTextFilter,
  parseToolCalls,
  toToolSpecs,
  toolCallText,
  toolsPromptSection,
  type ParsedOutput,
  type ToolSpec
} from "./text-tool-calls.js";
export type { ExtensionTab } from "./extension-tab.js";
export { GeminiProvider };
export { LlamaProvider };
export { NodeLlamaCppProvider };
export {
  StableDiffusionCppProvider,
  type SdCppGeneratedImage,
  type SdCppGenerateImageParams,
  type SdCppGenerateImageResult
} from "./sdcpp-provider.js";
export {
  AceStepProvider,
  ACESTEP_BACKEND,
  ACESTEP_PROVIDER_ID,
  defaultAceStepInstall,
  startAceStepProbeServer,
  type AceStepInstall,
  type AceStepInstallLocator,
  type AceStepProviderOptions,
  type AceStepResolution
} from "./acestep-provider.js";
export { AceServerSupervisor, type AceServerLaunch } from "./acestep-server.js";
export { Wan2GPProvider, resetWan2GPListings, wan2gpBaseSettings, wan2gpResolution } from "./wan2gp-provider.js";
export { findInstalledWan2GP, stopWan2GPServer, warmWan2GPServer, withWan2GPClient } from "./wan2gp-server.js";
export {
  downloadWan2GPModel,
  markWan2GPModelAvailable,
  resetWan2GPFileStatus,
  wan2gpCatalog,
  wan2gpFileStatus
} from "./wan2gp-models.js";
export type { Wan2GPDownloadProgress, Wan2GPFileStatus } from "./wan2gp-models.js";
export type { Wan2GPConnection } from "./wan2gp-server.js";
export {
  WAN2GP_CANCEL_TIMEOUT_MS,
  WAN2GP_DEFAULT_MAX_MEDIA_BYTES,
  WAN2GP_DEFAULT_SERVER_URL,
  WAN2GP_MAX_MEDIA_BYTES,
  Wan2GPClient,
  Wan2GPError,
  Wan2GPTimeoutError,
  parseWan2GPToolResult,
  wan2gpAudioFilename,
  wan2gpFirstGalleryItem,
  wan2gpImageFilename,
  wan2gpJobErrorMessage,
  wan2gpMediaTypeFor,
  wan2gpOrigin,
  wan2gpProgressFromJob,
  wan2gpTransferUrl,
  wan2gpVideoFilename
} from "./wan2gp-client.js";
export type {
  Wan2GPClientOptions,
  Wan2GPGalleryItem,
  Wan2GPPollOptions,
  Wan2GPProgress,
  Wan2GPRecord
} from "./wan2gp-client.js";
export { SD_CPP_MODELS, type SdCppModelSpec } from "./sdcpp-models.js";
export { ACESTEP_REPO_ID, aceStepDitFor } from "./acestep-models.js";
export { OpenAIProvider };
export { snapToGptImage2Size } from "./gpt-image-size.js";
export { CodexProvider };
export { OllamaProvider };
export { GroqProvider };
export { MinimaxProvider };
export { MistralProvider };
export { MoonshotProvider };
export { ZaiProvider };
export { SarvamProvider };
export { OpenRouterProvider };
export { RequestyProvider };
export { OpperProvider };
export { CheaperInferenceProvider };
export { APIRouteProvider };
export { RuncrateProvider };
export { StandardComputeProvider };
export { UberLLMProvider };
export { MorseProvider };
export { TogetherProvider };
export { AlibabaProvider };
export { BytePlusProvider };
export { CerebrasProvider };
export { EvolinkProvider };
export { GMIProvider };
export { MetaProvider };
export { DeepSeekProvider };
export {
  AzureOpenAIProvider,
  azureOpenAIResourceRoot,
  inferAzureDeploymentKind,
  parseAzureDeployments
} from "./azure-openai-provider.js";
export type {
  AzureDeployment,
  AzureDeploymentKind
} from "./azure-openai-provider.js";
export { BedrockProvider };
export { XAIProvider };
export { LMStudioProvider };
export { VLLMProvider };
export { CustomOpenAIProvider };
export type { CustomOpenAIProviderConfig } from "./custom-openai-provider.js";
export {
  syncCustomProviders,
  listCustomProviderIds
} from "./custom-provider-registry.js";
export { HuggingFaceProvider };
export { PythonProvider };
export { ReplicateProvider };
export { withReplicateRetry } from "./replicate-retry.js";
export { FalProvider };
export { NodetoolProvider };
export { KieProvider };
export { ComfyCloudProvider };
export {
  ComfyProvider,
  COMFY_PROVIDER_ID,
  COMFY_CLOUD_ORIGIN as COMFY_PROVIDER_CLOUD_ORIGIN,
  QueuedComfyJob,
  cloudTransport,
  v2Transport,
  serverTransport,
  connectComfyWorker,
  fetchComfyWorkerObjectInfo,
  bridgeTransport,
  workerTransport,
  fetchComfyCloudObjectInfo,
  fetchComfyServerObjectInfo,
  clearComfyProviderObjectInfoCache,
  describeComfyError,
  workerHttpOrigin as comfyWorkerHttpOrigin,
  sniffComfyMedia,
  type ComfyPrompt as ComfyProviderPrompt,
  type ComfyAssetHandle as ComfyProviderAssetHandle,
  type ComfyOutput as ComfyProviderOutput,
  type ComfyJobError as ComfyProviderJobError,
  type ComfyRunEvent as ComfyProviderRunEvent,
  type ComfyJob as ComfyProviderJob,
  type ComfyTransport as ComfyProviderTransport,
  type ComfyLiveFrame as ComfyProviderLiveFrame,
  type ComfyMediaInput,
  type ComfyExecutionOutput,
  type ComfyLogEntry,
  type ComfyNodeStatusUpdate,
  type ComfyProviderEvent,
  type ComfyExecutionResult,
  type ComfyWorkflowParams,
  type ComfyCloudParams,
  type ComfyWorkerParams,
  type ComfyGraphTarget,
  type ComfyGraphParams
} from "./comfy-provider.js";
export { comfyCloudFetch } from "./comfy-fetch.js";
export {
  registerWebhookWait,
  resolveWebhook,
  rejectWebhook,
  hasPendingWebhook,
  pendingCount as kieWebhookPendingCount
} from "./kie-webhook-registry.js";
export {
  isValidKieWebhookToken,
  kieWebhookCallbackUrl
} from "./kie-endpoint.js";
export {
  AtlasWebhookWaitTimeout,
  registerAtlasWebhookWait,
  resolveAtlasWebhook,
  rejectAtlasWebhook,
  hasPendingAtlasWebhook,
  atlasWebhookPendingCount
} from "./atlascloud-webhook-registry.js";
export { ElevenLabsProvider };
export { DeepgramProvider };
export { AssemblyAIProvider };
export { TopazProvider };
export { ReveProvider };
export { AtlasCloudProvider };
export { AkiProvider };
export { MeshyProvider };
export { RodinProvider };
export { CohereProvider };
export { VoyageProvider };
export { JinaProvider };
export { AssetFeedProvider };
export {
  FakeProvider,
  createFakeToolCall,
  createSimpleFakeProvider,
  createStreamingFakeProvider,
  createToolCallingFakeProvider
} from "./fake-provider.js";
export type { FakeProviderOptions } from "./fake-provider.js";
export {
  CassetteProvider,
  CassetteStore,
  createEmptyCassette,
  stableStringify,
  hashString,
  normalizeRequest,
  hashRequest
} from "./cassette-provider.js";
export type {
  CassetteMode,
  CassetteMethod,
  CassetteRequest,
  CassetteInteraction,
  Cassette,
  CassetteProviderOptions,
  ProviderFault,
  ProviderFaultKind
} from "./cassette-provider.js";
export {
  ScriptedProvider,
  planScript,
  multiTaskPlanScript,
  stepScript,
  codeStepScript,
  textScript,
  toolCallScript,
  autoScript,
  toolThenFinishScript
} from "./scripted-provider.js";
export type {
  ScriptFn,
  ScriptItem,
  TaskPlanSpec,
  MultiTaskPlanSpec,
  ScriptedDownloadCall,
  ScriptedEndpointReply,
  ScriptedEndpointResponse,
  ScriptedProviderOptions,
  ScriptedUploadCall
} from "./scripted-provider.js";
export { sampleForSchema } from "./fake-schema-answer.js";
export {
  registerProvider,
  getRegisteredProvider,
  getProvider,
  getProviderSecretKey,
  isProviderConfigured,
  listRegisteredProviderIds,
  readCredentialEnv,
  resolveCredentialValue,
  unregisterProvider
} from "./provider-registry.js";
export type {
  GetSecret,
  ProviderAccess,
  ProviderRegistration,
  ProviderRegistrationMetadata
} from "./provider-registry.js";
export {
  annotateProviderError,
  httpStatusFromError,
  markContextExceeded,
  providerFailureDetail
} from "./provider-error.js";
// The redaction the provider debug dump applies to a failed request. Exported
// because anything that sends a transcript somewhere else — chat compaction
// hands one to a summarizer — must strip the same credentials on the way out.
export { sanitizeForLog, type LogSafeValue } from "./provider-request-log.js";
export type { ProviderFailureDetail } from "./provider-error.js";
export {
  ContentFilterRefusal,
  isContentFilterRefusal
} from "./content-filter.js";
export {
  checkCredential,
  isCredentialVerifiable,
  setCredentialCheckOverride,
  verifiableCredentialKeys
} from "./credential-check.js";
export type {
  CredentialCheckStatus,
  CredentialCheckResult,
  CredentialCheckContext,
  CredentialAccount,
  CredentialAccountState,
  CheckCredentialOptions
} from "./credential-check.js";
export {
  cachedProviderCredit,
  clearProviderCredit,
  creditAccountFor,
  creditAccountKey,
  creditBlockReason,
  creditEndpointProviderIds,
  fetchProviderCredit,
  hasCreditEndpoint,
  markProviderCreditExhausted,
  readProviderCredit
} from "./provider-credits.js";
export type {
  CreditAccount as ProviderCreditAccount,
  ProviderCredit,
  ProviderCreditState,
  ProviderCreditUnit,
  ReadProviderCreditOptions
} from "./provider-credits.js";
export {
  listOfflineModelIds,
  listOfflineRequiredTextInputs,
  offlineModelIndexProviders
} from "./offline-model-index.js";
// OpenAI OAuth subsystem is intentionally NOT re-exported here. Its callback
// server, browser launcher and keychain access are Node-only (they statically
// import node:http / node:child_process), and this barrel is pulled into the
// browser worker bundle via the runtime root. Import it from the dedicated
// Node-only subpath instead: `@nodetool-ai/runtime/oauth`.
import {
  registerProvider as registerBuiltinProvider,
  listRegisteredProviderIds as listBuiltinProviderIds,
  unregisterProvider as unregisterBuiltinProvider
} from "./provider-registry.js";
import {
  PROVIDER_IDS,
  CLOUD_PROFILE_ENV,
  NODE_ENV_VAR,
  isCloudProfileActive,
  isCloudProvider,
  isSelfServeProvider
} from "@nodetool-ai/protocol";
export type {
  ProviderId,
  LanguageModel,
  ImageModel,
  VideoModel,
  VideoEndFrame,
  TTSModel,
  ASRModel,
  ModelAdapterInfo,
  ModelArtifactRef,
  RerankModel,
  RerankParams,
  RerankResult,
  EstimateDepthParams,
  RemoveBackgroundParams,
  MusicConditioning,
  MusicModel,
  AudioToAudioModel,
  AudioToAudioParams,
  EmbeddingModel,
  ToolCall,
  ProviderTool,
  ProviderSkill,
  ProviderToolResult,
  ProviderToolErrorResult,
  ProviderThinkingConfig,
  ProviderThinkingDisplay,
  ProviderEffort,
  ProviderCacheControl,
  ProviderToolCaller,
  Message,
  MessageContent,
  MessageTextContent,
  MessageImageContent,
  MessageAudioContent,
  MessageDocumentContent,
  MessageCitation,
  MessageCharCitation,
  MessagePageCitation,
  MessageContentBlockCitation,
  MessageWebSearchCitation,
  MessageSearchResultCitation,
  Model3D,
  TextTo3DParams,
  ImageTo3DParams,
  TextToImageParams,
  TextToMusicParams,
  ImageToImageParams,
  InpaintingParams,
  SegmentImageParams,
  ImageSegmentationMask,
  SegmentPoint,
  ImageBox,
  TextToVideoParams,
  ImageToVideoParams,
  ReferenceToVideoInputs,
  ReferenceToVideoParams,
  EntityReference,
  NamedReferenceImage,
  ProviderStreamItem,
  ProviderSession,
  ProviderSessionUpdate,
  ProviderMessageEvent,
  ProviderStop,
  StreamingAudioChunk,
  EncodedAudioResult,
  AudioChunk,
  ASRResult
} from "./types.js";
export {
  openNodeWebSocket,
  type ProviderWebSocket,
  type ProviderWebSocketRequest
} from "./openai-provider.js";
export {
  runNativeWebSearch,
  type NativeWebSearchResult,
  type NativeWebSource
} from "./native-web-search.js";
export {
  applyEntityReferences,
  injectEntityDescriptors
} from "./entity-references.js";
export {
  isChunk,
  isToolCall,
  isProviderSessionUpdate,
  isProviderMessageEvent,
  isProviderStop,
  isProviderToolErrorResult,
  PROVIDER_STOP_ABORTED,
  WEB_SEARCH_TOOL_NAME,
  IMAGE_GENERATION_TOOL_NAME
} from "./types.js";

// Register hosted providers with the secret key NAME each one needs but no
// pre-resolved value. Pre-baking `process.env[KEY]` here at module-load time
// would shadow the encrypted DB: a stale or expired env value would short-
// circuit the registry's resolution branch (which only re-resolves when the
// kwarg is empty/null). Empty-string declarations force every getProvider()
// call to ask the supplied `getSecret` (DB-then-env) at instantiation time.
registerBuiltinProvider(PROVIDER_IDS.OPENAI, OpenAIProvider, {
  OPENAI_API_KEY: ""
});
// Codex: OpenAI via ChatGPT OAuth login. The token (resolved + refreshed from
// the stored OAuth credential by the host's getSecret) stands in for an API key.
registerBuiltinProvider(PROVIDER_IDS.CODEX, CodexProvider, {
  CODEX_ACCESS_TOKEN: ""
});
registerBuiltinProvider(PROVIDER_IDS.ANTHROPIC, AnthropicProvider, {
  ANTHROPIC_API_KEY: ""
});
// Claude Agent: Claude via the logged-in `claude` CLI subscription (no API
// key), run headless. Registered with no credential kwargs — auth lives in the
// CLI's own store, so the provider is always "configured"; a missing CLI
// surfaces at call time. CLAUDE_CLI_PATH is optional: unset, the provider finds
// the CLI on PATH or in the usual install locations. Pruned from the cloud
// profile (in NON_CLOUD_PROVIDER_IDS) since it needs a local executable and
// subscription.
registerBuiltinProvider(
  PROVIDER_IDS.CLAUDE_AGENT_SDK,
  ClaudeAgentProvider,
  {},
  { CLAUDE_CLI_PATH: "" }
);
// Antigravity: Google's `agy` CLI in headless mode, on the machine's signed-in
// Antigravity account (no API key). A missing CLI surfaces through
// unavailableReason and at call time. Pruned from the cloud profile
// (NON_CLOUD_PROVIDER_IDS) since it needs a local executable and account.
registerBuiltinProvider(PROVIDER_IDS.ANTIGRAVITY, AntigravityProvider, {});
// Copilot: GitHub's `copilot` CLI over its Agent Client Protocol server, on the
// machine's signed-in Copilot account (no API key). A missing CLI surfaces
// through `unavailableReason`.
registerBuiltinProvider(PROVIDER_IDS.COPILOT, CopilotProvider, {});
// Dreamina: image, video and music generation through the user's logged-in Dreamina tab, driven
// by the NodeTool Chrome extension. No credentials; it lists no models until an
// extension is attached. Pruned from the cloud profile (NON_CLOUD_PROVIDER_IDS).
registerBuiltinProvider(PROVIDER_IDS.DREAMINA, DreaminaProvider, {});
// ChatGPT: chat and image generation through the user's logged-in chatgpt.com
// tab, driven by the NodeTool Chrome extension. No credentials. Pruned from the
// cloud profile (NON_CLOUD_PROVIDER_IDS).
registerBuiltinProvider(PROVIDER_IDS.CHATGPT, ChatGPTProvider, {});
// Gemini web: image generation through the user's logged-in gemini.google.com
// tab, driven by the NodeTool Chrome extension. No credentials. Pruned from the
// cloud profile (NON_CLOUD_PROVIDER_IDS).
registerBuiltinProvider(PROVIDER_IDS.GEMINI_WEB, GeminiWebProvider, {});
// Google Flow: image and video generation through the user's logged-in
// flow.google.com tab, driven by the NodeTool Chrome extension. No credentials.
// Pruned from the cloud profile (NON_CLOUD_PROVIDER_IDS).
registerBuiltinProvider(PROVIDER_IDS.GOOGLE_FLOW, GoogleFlowProvider, {});
registerBuiltinProvider(PROVIDER_IDS.GEMINI, GeminiProvider, {
  GEMINI_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.GROQ, GroqProvider, { GROQ_API_KEY: "" });
registerBuiltinProvider(PROVIDER_IDS.MISTRAL, MistralProvider, {
  MISTRAL_API_KEY: ""
});
// Kimi: KIMI_REGION picks the international (api.moonshot.ai) or China
// (api.moonshot.cn) host.
registerBuiltinProvider(
  PROVIDER_IDS.MOONSHOT,
  MoonshotProvider,
  { KIMI_API_KEY: "" },
  { KIMI_REGION: "" }
);
registerBuiltinProvider(PROVIDER_IDS.SARVAM, SarvamProvider, {
  SARVAM_API_KEY: ""
});
// MiniMax: MINIMAX_REGION picks the international (api.minimax.io) or China
// (api.minimax.cn) host for every endpoint. MINIMAX_IMAGE_REGION, when set,
// still overrides it for H3 image requests.
registerBuiltinProvider(
  PROVIDER_IDS.MINIMAX,
  MinimaxProvider,
  { MINIMAX_API_KEY: "" },
  { MINIMAX_REGION: "", MINIMAX_IMAGE_REGION: "" }
);
// Z.ai GLM: ZAI_REGION picks the international (api.z.ai) or China
// (open.bigmodel.cn) host.
registerBuiltinProvider(
  PROVIDER_IDS.ZAI,
  ZaiProvider,
  { ZAI_API_KEY: "" },
  { ZAI_REGION: "" }
);
registerBuiltinProvider(PROVIDER_IDS.REPLICATE, ReplicateProvider, {
  REPLICATE_API_TOKEN: ""
});
registerBuiltinProvider(PROVIDER_IDS.FAL_AI, FalProvider, { FAL_API_KEY: "" });
// NodeTool's own managed models: curated delegates on platform-owned keys,
// metered against the user's credit balance. Registered with no required
// kwargs — availability is per model, decided by which platform keys are set
// (the model listers return only funded entries).
registerBuiltinProvider(
  PROVIDER_IDS.NODETOOL,
  NodetoolProvider,
  {},
  {
    NODETOOL_PLATFORM_FAL_KEY: "",
    NODETOOL_PLATFORM_ANTHROPIC_KEY: "",
    NODETOOL_PLATFORM_OPENROUTER_KEY: ""
  }
);
registerBuiltinProvider(PROVIDER_IDS.KIE, KieProvider, { KIE_API_KEY: "" });
// Comfy: the Comfy Router's partner models (image, video, speech, chat) behind
// one key. The `lib.comfy` nodes use the same key to run ComfyUI graphs.
registerBuiltinProvider(PROVIDER_IDS.COMFY_CLOUD, ComfyCloudProvider, {
  COMFY_API_KEY: ""
});
// Unified ComfyUI workflow execution provider (local server, Comfy Cloud,
// and NodeTool ComfyUI workers). No required secrets because local servers
// and workers need no API key; settings/secrets resolve optionally.
registerBuiltinProvider(
  COMFY_PROVIDER_ID,
  ComfyProvider,
  {},
  {
    COMFY_API_KEY: "",
    COMFY_TARGET: "",
    COMFY_SERVER_URL: "",
    COMFY_WORKER_URL: "",
    COMFY_WORKER_TOKEN: ""
  },
  { access: "local_service", displayName: "ComfyUI" }
);
registerBuiltinProvider(PROVIDER_IDS.ELEVENLABS, ElevenLabsProvider, {
  ELEVENLABS_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.DEEPGRAM, DeepgramProvider, {
  DEEPGRAM_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.ASSEMBLYAI, AssemblyAIProvider, {
  ASSEMBLYAI_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.TOPAZ, TopazProvider, {
  TOPAZ_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.REVE, ReveProvider, { REVE_API_KEY: "" });
registerBuiltinProvider(PROVIDER_IDS.ATLASCLOUD, AtlasCloudProvider, {
  ATLASCLOUD_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.HIGGSFIELD, HiggsfieldProvider, {
  HIGGSFIELD_API_KEY_ID: "",
  HIGGSFIELD_API_KEY_SECRET: ""
});
registerBuiltinProvider(PROVIDER_IDS.USEAPI, UseapiProvider, {
  USEAPI_API_TOKEN: ""
}, {
  USEAPI_GOOGLE_FLOW_EMAIL: "",
  USEAPI_DREAMINA_ACCOUNT: ""
});
registerBuiltinProvider(PROVIDER_IDS.VGENV, VgenvProvider, {
  VGENV_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.TOAPIS, ToapisProvider, {
  TOAPIS_API_KEY: ""
});
// Kling: KLING_REGION picks the Singapore (international) or Beijing (China) host.
registerBuiltinProvider(
  PROVIDER_IDS.KLING,
  KlingProvider,
  { KLING_API_KEY: "" },
  { KLING_REGION: "" }
);
registerBuiltinProvider(PROVIDER_IDS.BFL, BflProvider, { BFL_API_KEY: "" });
registerBuiltinProvider(PROVIDER_IDS.GIKY, GikyProvider, { GIKY_API_KEY: "" });
registerBuiltinProvider(PROVIDER_IDS.AKI, AkiProvider, { AKI_API_KEY: "" });
registerBuiltinProvider(PROVIDER_IDS.MESHY, MeshyProvider, {
  MESHY_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.RODIN, RodinProvider, {
  RODIN_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.OPENROUTER, OpenRouterProvider, {
  OPENROUTER_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.REQUESTY, RequestyProvider, {
  REQUESTY_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.OPPER, OpperProvider, {
  OPPER_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.CHEAPER_INFERENCE, CheaperInferenceProvider, {
  CHEAPER_INFERENCE_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.API_ROUTE, APIRouteProvider, {
  API_ROUTE_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.RUNCRATE, RuncrateProvider, {
  RUNCRATE_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.STANDARD_COMPUTE, StandardComputeProvider, {
  STANDARDCOMPUTE_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.UBERLLM, UberLLMProvider, {
  UBERLLM_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.MORSE, MorseProvider, {
  MORSE_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.TOGETHER, TogetherProvider, {
  TOGETHER_API_KEY: ""
});
// Alibaba Model Studio: DASHSCOPE_REGION picks the international (Singapore)
// or China (Beijing) endpoint. A set DASHSCOPE_BASE_URL wins over the region,
// so its fallback is empty and the provider applies the default.
registerBuiltinProvider(
  PROVIDER_IDS.ALIBABA,
  AlibabaProvider,
  { DASHSCOPE_API_KEY: "" },
  { DASHSCOPE_BASE_URL: "", DASHSCOPE_REGION: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.BYTEPLUS,
  BytePlusProvider,
  { BYTEPLUS_ARK_API_KEY: "" },
  { BYTEPLUS_ARK_BASE_URL: BYTEPLUS_DEFAULT_BASE_URL }
);
registerBuiltinProvider(PROVIDER_IDS.CEREBRAS, CerebrasProvider, {
  CEREBRAS_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.EVOLINK, EvolinkProvider, {
  EVOLINK_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.GMI, GMIProvider, { GMI_API_KEY: "" });
registerBuiltinProvider(PROVIDER_IDS.META, MetaProvider, { META_API_KEY: "" });
registerBuiltinProvider(PROVIDER_IDS.COHERE, CohereProvider, {
  COHERE_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.VOYAGE, VoyageProvider, {
  VOYAGE_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.JINA, JinaProvider, { JINA_API_KEY: "" });
registerBuiltinProvider(PROVIDER_IDS.ASSETFEED, AssetFeedProvider, {
  ASSETFEED_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.DEEPSEEK, DeepSeekProvider, {
  DEEPSEEK_API_KEY: ""
});
registerBuiltinProvider(PROVIDER_IDS.XAI, XAIProvider, { XAI_API_KEY: "" });
// Azure OpenAI / Microsoft Foundry: models are the user's deployment names.
// The API version is optional; without it requests use the v1 API. The
// speech region is needed only for MAI-Voice deployments.
registerBuiltinProvider(
  PROVIDER_IDS.AZURE_OPENAI,
  AzureOpenAIProvider,
  { AZURE_OPENAI_API_KEY: "", AZURE_OPENAI_ENDPOINT: "" },
  { AZURE_OPENAI_DEPLOYMENTS: "", AZURE_OPENAI_API_VERSION: "", AZURE_SPEECH_REGION: "" }
);
// Amazon Bedrock: SigV4-signed with an IAM access key. Models are listed from
// the region unless BEDROCK_MODEL_IDS pins them.
registerBuiltinProvider(
  PROVIDER_IDS.BEDROCK,
  BedrockProvider,
  { BEDROCK_ACCESS_KEY_ID: "", BEDROCK_SECRET_ACCESS_KEY: "" },
  { BEDROCK_SESSION_TOKEN: "", BEDROCK_REGION: "", BEDROCK_MODEL_IDS: "" }
);
registerBuiltinProvider(PROVIDER_IDS.HUGGINGFACE, HuggingFaceProvider, {
  HF_TOKEN: ""
});

// Local-only providers — require local servers/CLIs. Gated on the cloud
// profile (not raw NODETOOL_ENV) so self-hosted production deployments that
// set NODETOOL_NODE_PROFILE=full can point these at sidecar containers
// (llama.cpp, vLLM, Ollama) while the commercial cloud keeps them off.
const _envProcess =
  typeof process !== "undefined"
    ? process
    : { env: {} as Record<string, string | undefined> };
const _cloudProfile = isCloudProfileActive(
  _envProcess.env[CLOUD_PROFILE_ENV],
  _envProcess.env[NODE_ENV_VAR]
);

// Gemini through Vertex AI. The project is required. The credential is a pasted
// service account key or Vertex API key, or, off the cloud profile, the
// machine's own Application Default Credentials (`gcloud auth
// application-default login`). On the cloud profile those would be the
// server's identity, so they are never read there.
registerBuiltinProvider(
  PROVIDER_IDS.GEMINI_VERTEX,
  GeminiVertexProvider,
  { GOOGLE_CLOUD_PROJECT: "", _allowApplicationDefault: !_cloudProfile },
  {
    GOOGLE_CLOUD_LOCATION: "",
    GOOGLE_VERTEX_CREDENTIALS: "",
    GOOGLE_VERTEX_API_KEY: ""
  },
  { displayName: "Gemini (Google Cloud)" }
);
if (!_cloudProfile) {
  // Ollama defaults to the standard local daemon port so the provider is
  // usable out-of-the-box. The URL is registered as an optionalKwarg so it
  // re-resolves from the secret store / env on every getProvider() call —
  // users changing OLLAMA_API_URL (or the context length and keep-alive) in
  // Settings → Integrations → Local Model Servers see the change take effect
  // without a restart. Empty kwargs keep isProviderConfigured() returning
  // true for the zero-config localhost case.
  registerBuiltinProvider(
    PROVIDER_IDS.OLLAMA,
    OllamaProvider,
    {},
    {
      OLLAMA_API_URL: OLLAMA_DEFAULT_URL,
      OLLAMA_CONTEXT_LENGTH: "",
      OLLAMA_KEEP_ALIVE: ""
    },
    { access: "local_service", displayName: "Ollama" }
  );
  // LM Studio: URL (and optional API key) are user-configurable in
  // Settings → Integrations → Local Model Servers. Register them as optionalKwargs so the
  // registry resolves them from the secret store / env on every
  // getProvider() call — that way changing the port in settings takes
  // effect immediately without forcing isProviderConfigured() to return
  // false when the user hasn't set anything (LM Studio runs at the default
  // localhost:1234 out of the box).
  registerBuiltinProvider(
    PROVIDER_IDS.LMSTUDIO,
    LMStudioProvider,
    {},
    {
      LMSTUDIO_API_URL: LMSTUDIO_DEFAULT_URL,
      LMSTUDIO_API_KEY: "lm-studio"
    },
    { access: "local_service", displayName: "LM Studio" }
  );
  // llama.cpp OpenAI-compatible server — URL only from Settings / env (no
  // default host). Empty kwarg keeps the provider "unavailable" until configured.
  registerBuiltinProvider(
    PROVIDER_IDS.LLAMA_CPP,
    LlamaProvider,
    { LLAMA_CPP_URL: "" },
    { LLAMA_API_KEY: "", LLAMA_CPP_CONTEXT_LENGTH: "" },
    { access: "local_service", displayName: "llama.cpp server" }
  );
  // In-process llama.cpp via the native node-llama-cpp binding. No secret
  // required; models are GGUF files under NODE_LLAMA_CPP_MODELS_DIR (defaults
  // to the shared llama.cpp cache). Optional GPU backend override.
  registerBuiltinProvider(
    PROVIDER_IDS.NODE_LLAMA_CPP,
    NodeLlamaCppProvider,
    {},
    {
      NODE_LLAMA_CPP_MODELS_DIR: "",
      NODE_LLAMA_CPP_GPU_BACKEND: "",
      MODEL_FOLDERS: ""
    },
    { access: "in_process", displayName: "llama.cpp local" }
  );
  // stable-diffusion.cpp: starts the `sd-cpp` runtime package's sd-server on
  // demand. No secret; SD_CPP_SERVER_PATH points at another sd-server.
  // MODEL_FOLDERS adds checkpoints from folders such as ComfyUI's models.
  registerBuiltinProvider(
    PROVIDER_IDS.STABLE_DIFFUSION_CPP,
    StableDiffusionCppProvider,
    {},
    { SD_CPP_SERVER_PATH: "", MODEL_FOLDERS: "" },
    { access: "local_service", displayName: "stable-diffusion.cpp" }
  );
  // ACE-Step music mode: starts acestep.cpp's ace-server on demand, or uses
  // the remote one ACESTEP_SERVER_URL names. No secret.
  registerBuiltinProvider(
    PROVIDER_IDS.ACESTEP,
    AceStepProvider,
    {},
    {
      ACESTEP_SERVER_PATH: "",
      ACESTEP_MODELS_DIR: "",
      ACESTEP_SERVER_URL: "",
      ACESTEP_KEEP_LOADED: ""
    },
    { access: "local_service", displayName: "ACE-Step" }
  );
  // Wan2GP: a server the user runs, reached over MCP. WAN2GP_MCP_URL
  // and WAN2GP_MCP_TOKEN re-resolve on every getProvider() call, so a changed
  // setting applies without a restart. The model list is empty while no
  // server answers.
  registerBuiltinProvider(
    PROVIDER_IDS.WANGP,
    Wan2GPProvider,
    {},
    { WAN2GP_MCP_URL: "", WAN2GP_MCP_TOKEN: "" },
    { access: "local_service", displayName: "Wan2GP" }
  );
  // vLLM — base URL from Settings / env; optional API key defaults like LM Studio.
  registerBuiltinProvider(
    PROVIDER_IDS.VLLM,
    VLLMProvider,
    { VLLM_BASE_URL: "" },
    { VLLM_API_KEY: "sk-no-key-required" },
    { access: "local_service", displayName: "vLLM" }
  );
  // Headless Chromium/CDP browser service for screenshots and 3D glTF renders.
  registerBuiltinProvider(
    BROWSER_PROVIDER_ID,
    BrowserProvider,
    {},
    { CHROME_PATH: "" },
    { access: "local_service", displayName: "Browser (Chrome CDP)" }
  );
}

// Explicit fake media works without credentials. Keep test chat models opt-in
// so registering this provider does not change automatic language-model choices.
registerBuiltinProvider(PROVIDER_IDS.FAKE, FakeProvider, {
  includeLanguageModels:
    _envProcess.env["NODETOOL_ENV"] !== "production" &&
    _envProcess.env["NODETOOL_ENABLE_FAKE_PROVIDER"] === "1"
}, {}, { access: "in_process", displayName: "Fake (no-cost test media)" });

// Cloud profile (production default, or NODETOOL_NODE_PROFILE=cloud; disabled
// by NODETOOL_NODE_PROFILE=full): drop the providers a cloud server cannot
// reach on the user's behalf — local engines and the local-CLI subscription.
// Every hosted API stays, since it works the same from a Fly machine as from a
// laptop. Pruning after registration — rather than gating each register call —
// keeps the registration block above untouched and works regardless of which
// providers a future edit adds.
if (_cloudProfile) {
  for (const id of listBuiltinProviderIds()) {
    if (!isCloudProvider(id)) unregisterBuiltinProvider(id);
  }
} else {
  // Off the cloud profile — a desktop install, a dev checkout, or a
  // self-hosted server (NODETOOL_NODE_PROFILE=full) — drop the mirror image:
  // the providers only the commercial cloud can reach. `nodetool` spends
  // NodeTool's own platform keys against a user's credit balance, so outside
  // the cloud product it is a provider card with no wallet behind it. Users
  // here bring their own keys, and every BYOK provider above still works.
  for (const id of listBuiltinProviderIds()) {
    if (!isSelfServeProvider(id)) unregisterBuiltinProvider(id);
  }
}
export { objectTrackingRequestSchema, trackingRegionSchema, parseObjectTrackingResult } from "./object-tracking.js";
export type { ObjectTrackingRequest, ObjectTrackingResult, ObjectTrackingParams, TrackingRegion } from "./object-tracking.js";
export {
  BrowserProvider,
  BROWSER_PROVIDER_ID,
  closeBrowserProviderRenderer
} from "./browser-provider.js";
export type {
  BrowserScreenshotParams,
  BrowserRenderModel3DParams,
  BrowserProviderOptions,
  BrowserViewport,
  BrowserWaitUntil,
  BrowserModel3DLightingPreset,
  BrowserModel3DRenderPass
} from "./browser-provider.js";
