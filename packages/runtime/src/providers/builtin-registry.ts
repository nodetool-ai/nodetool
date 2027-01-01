/**
 * Built-in provider registrations (lazy-loaded per provider on first
 * {@link getProvider} call) plus lightweight registry and credit helpers.
 *
 * Importing this subpath (`@nodetool-ai/runtime/provider-registry`) registers
 * all built-in provider metadata without statically importing any provider
 * class, SDK, pricing table, or media library.
 */
import {
  PROVIDER_IDS,
  CLOUD_PROFILE_ENV,
  NODE_ENV_VAR,
  isCloudProfileActive,
  isCloudProvider,
  isSelfServeProvider
} from "@nodetool-ai/protocol";
import {
  OLLAMA_DEFAULT_URL,
  LMSTUDIO_DEFAULT_URL,
  BYTEPLUS_DEFAULT_BASE_URL,
  COMFY_PROVIDER_ID,
  BROWSER_PROVIDER_ID
} from "./defaults.js";
import {
  registerLazyProvider as registerBuiltinProvider,
  listRegisteredProviderIds as listBuiltinProviderIds,
  unregisterProvider as unregisterBuiltinProvider
} from "./provider-registry.js";

export {
  registerProvider,
  registerLazyProvider,
  getRegisteredProvider,
  getBoundProviderCredential,
  hasLiveBearerResolver,
  runWithBoundProviderCredential,
  currentBoundProviderCredential,
  setCredentialSourceLookup,
  setAtomicSecretWithSourceLookup,
  resolveCredentialKeySource,
  resolveActiveProviderCredentialAtomic,
  getProvider,
  loadProviderClass,
  getProviderAuthMethods,
  getProviderCredentialGroups,
  getProviderSecretKey,
  isOAuthTokenKey,
  resolveActiveProviderCredential,
  isProviderConfigured,
  listRegisteredProviderIds,
  readCredentialEnv,
  resolveCredentialValue,
  unregisterProvider
} from "./provider-registry.js";
export type {
  ActiveProviderCredential,
  AtomicSecretWithSourceLookup,
  CredentialSourceLookup,
  GetSecret,
  ProviderAccess,
  ProviderAuthMethods,
  ProviderConstructor,
  ProviderLoader,
  ProviderRegistration,
  ProviderRegistrationMetadata
} from "./provider-registry.js";
export {
  creditAccountFor,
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
  OLLAMA_DEFAULT_URL,
  LMSTUDIO_DEFAULT_URL,
  BYTEPLUS_DEFAULT_BASE_URL,
  COMFY_PROVIDER_ID,
  BROWSER_PROVIDER_ID
} from "./defaults.js";
export { imageModelTasks } from "../image-model-tasks.js";
export type { BaseProvider } from "./base-provider.js";
export type { ModelAdapterInfo, ModelArtifactRef } from "./types.js";

export const FAL_PROVIDER_ID = PROVIDER_IDS.FAL_AI;

// Register hosted providers with the secret key NAME each one needs but no
// pre-resolved value. Empty-string declarations force every getProvider()
// call to ask the supplied `getSecret` (DB-then-env) at instantiation time.
registerBuiltinProvider(
  PROVIDER_IDS.OPENAI,
  () => import("./openai-provider.js").then((m) => m.OpenAIProvider),
  { OPENAI_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.CODEX,
  () => import("./codex-provider.js").then((m) => m.CodexProvider),
  { CODEX_ACCESS_TOKEN: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.ANTHROPIC,
  () => import("./anthropic-provider.js").then((m) => m.AnthropicProvider),
  { ANTHROPIC_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.CLAUDE_AGENT_SDK,
  () => import("./claude-agent-provider.js").then((m) => m.ClaudeAgentProvider),
  {},
  { CLAUDE_CLI_PATH: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.ANTIGRAVITY,
  () => import("./antigravity-provider.js").then((m) => m.AntigravityProvider),
  {}
);
registerBuiltinProvider(
  PROVIDER_IDS.COPILOT,
  () => import("./copilot-provider.js").then((m) => m.CopilotProvider),
  {}
);
registerBuiltinProvider(
  PROVIDER_IDS.DREAMINA,
  () => import("./dreamina-provider.js").then((m) => m.DreaminaProvider),
  {},
  { DREAMINA_CLI_PATH: "", DREAMINA_CREDIT_LIMIT: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.CHATGPT,
  () => import("./chatgpt-provider.js").then((m) => m.ChatGPTProvider),
  {}
);
registerBuiltinProvider(
  PROVIDER_IDS.GEMINI_WEB,
  () => import("./gemini-web-provider.js").then((m) => m.GeminiWebProvider),
  {}
);
registerBuiltinProvider(
  PROVIDER_IDS.GOOGLE_FLOW,
  () => import("./google-flow-provider.js").then((m) => m.GoogleFlowProvider),
  {}
);
registerBuiltinProvider(
  PROVIDER_IDS.SUNO,
  () => import("./suno-provider.js").then((m) => m.SunoProvider),
  { SUNO_ACCESS_TOKEN: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.GEMINI,
  () => import("./gemini-provider.js").then((m) => m.GeminiProvider),
  { GEMINI_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.GROQ,
  () => import("./groq-provider.js").then((m) => m.GroqProvider),
  { GROQ_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.MISTRAL,
  () => import("./mistral-provider.js").then((m) => m.MistralProvider),
  { MISTRAL_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.MOONSHOT,
  () => import("./moonshot-provider.js").then((m) => m.MoonshotProvider),
  { KIMI_API_KEY: "" },
  { KIMI_REGION: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.SARVAM,
  () => import("./sarvam-provider.js").then((m) => m.SarvamProvider),
  { SARVAM_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.MINIMAX,
  () => import("./minimax-provider.js").then((m) => m.MinimaxProvider),
  { MINIMAX_API_KEY: "" },
  { MINIMAX_REGION: "", MINIMAX_IMAGE_REGION: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.ZAI,
  () => import("./zai-provider.js").then((m) => m.ZaiProvider),
  { ZAI_API_KEY: "" },
  { ZAI_REGION: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.REPLICATE,
  () => import("./replicate-provider.js").then((m) => m.ReplicateProvider),
  { REPLICATE_API_TOKEN: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.FAL_AI,
  () => import("./fal-provider.js").then((m) => m.FalProvider),
  { FAL_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.NODETOOL,
  () => import("./nodetool-provider.js").then((m) => m.NodetoolProvider),
  {},
  {
    NODETOOL_PLATFORM_FAL_KEY: "",
    NODETOOL_PLATFORM_ANTHROPIC_KEY: "",
    NODETOOL_PLATFORM_OPENROUTER_KEY: "",
    NODETOOL_PLATFORM_GEMINI_KEY: "",
    NODETOOL_PLATFORM_COMFY_KEY: ""
  }
);
registerBuiltinProvider(
  PROVIDER_IDS.KIE,
  () => import("./kie-provider.js").then((m) => m.KieProvider),
  { KIE_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.COMFY_CLOUD,
  () => import("./comfy-cloud-provider.js").then((m) => m.ComfyCloudProvider),
  { COMFY_API_KEY: "" }
);
registerBuiltinProvider(
  COMFY_PROVIDER_ID,
  () => import("./comfy-provider.js").then((m) => m.ComfyProvider),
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
registerBuiltinProvider(
  PROVIDER_IDS.ELEVENLABS,
  () => import("./elevenlabs-provider.js").then((m) => m.ElevenLabsProvider),
  { ELEVENLABS_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.DEEPGRAM,
  () => import("./deepgram-provider.js").then((m) => m.DeepgramProvider),
  { DEEPGRAM_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.ASSEMBLYAI,
  () => import("./assemblyai-provider.js").then((m) => m.AssemblyAIProvider),
  { ASSEMBLYAI_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.TOPAZ,
  () => import("./topaz-provider.js").then((m) => m.TopazProvider),
  { TOPAZ_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.REVE,
  () => import("./reve-provider.js").then((m) => m.ReveProvider),
  { REVE_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.IMAGINEART,
  () => import("./imagineart-provider.js").then((m) => m.ImagineArtProvider),
  { IMAGINE_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.ATLASCLOUD,
  () => import("./atlascloud-provider.js").then((m) => m.AtlasCloudProvider),
  { ATLASCLOUD_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.HIGGSFIELD,
  () => import("./higgsfield-provider.js").then((m) => m.HiggsfieldProvider),
  {
    HIGGSFIELD_API_KEY_ID: "",
    HIGGSFIELD_API_KEY_SECRET: ""
  }
);
registerBuiltinProvider(
  PROVIDER_IDS.RUNWAY,
  () => import("./runway-provider.js").then((m) => m.RunwayProvider),
  { RUNWAY_ACCESS_TOKEN: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.PIKA,
  () => import("./pika-provider.js").then((m) => m.PikaProvider),
  { PIKA_ACCESS_TOKEN: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.KREA,
  () => import("./krea-provider.js").then((m) => m.KreaProvider),
  { KREA_API_KEY: "", authMode: "api_key" },
  {},
  { displayName: "Krea (API key)" }
);
registerBuiltinProvider(
  PROVIDER_IDS.KREA_ACCOUNT,
  () => import("./krea-provider.js").then((m) => m.KreaAccountProvider),
  { KREA_ACCESS_TOKEN: "" },
  {},
  { displayName: "Krea (your account)" }
);
registerBuiltinProvider(
  PROVIDER_IDS.USEAPI,
  () => import("./useapi-provider.js").then((m) => m.UseapiProvider),
  { USEAPI_API_TOKEN: "" },
  {
    USEAPI_GOOGLE_FLOW_EMAIL: "",
    USEAPI_DREAMINA_ACCOUNT: ""
  }
);
registerBuiltinProvider(
  PROVIDER_IDS.VGENV,
  () => import("./vgenv-provider.js").then((m) => m.VgenvProvider),
  { VGENV_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.TOAPIS,
  () => import("./toapis-provider.js").then((m) => m.ToapisProvider),
  { TOAPIS_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.STUDIOROUTER,
  () => import("./studiorouter-provider.js").then((m) => m.StudioRouterProvider),
  { STUDIOROUTER_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.KLING_MCP,
  () => import("./kling-mcp-provider.js").then((m) => m.KlingMcpProvider),
  {},
  {},
  {
    displayName: "Kling AI (your account)",
    connection: { kind: "mcp", service: "kling" }
  }
);
registerBuiltinProvider(
  PROVIDER_IDS.ELEVENLABS_MCP,
  () =>
    import("./mcp-profiles/elevenlabs-profile.js").then(
      (m) => m.ElevenLabsMcpProvider
    ),
  {},
  {},
  {
    displayName: "ElevenLabs (your account)",
    connection: { kind: "mcp", service: "elevenlabs" }
  }
);
registerBuiltinProvider(
  PROVIDER_IDS.KLING,
  () => import("./kling-provider.js").then((m) => m.KlingProvider),
  { KLING_API_KEY: "" },
  { KLING_REGION: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.BFL,
  () => import("./bfl-provider.js").then((m) => m.BflProvider),
  { BFL_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.GIKY,
  () => import("./giky-provider.js").then((m) => m.GikyProvider),
  { GIKY_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.LOOPLING,
  () => import("./loopling-provider.js").then((m) => m.LooplingProvider),
  { LOOPLING_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.PIXELDOJO,
  () => import("./pixeldojo-provider.js").then((m) => m.PixelDojoProvider),
  { PIXELDOJO_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.AKI,
  () => import("./aki-provider.js").then((m) => m.AkiProvider),
  { AKI_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.MESHY,
  () => import("./meshy-provider.js").then((m) => m.MeshyProvider),
  { MESHY_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.RODIN,
  () => import("./rodin-provider.js").then((m) => m.RodinProvider),
  { RODIN_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.OPENROUTER,
  () => import("./openrouter-provider.js").then((m) => m.OpenRouterProvider),
  { OPENROUTER_API_KEY: "" },
  { OPENROUTER_VIDEO_MAX_RESOLUTION: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.REQUESTY,
  () => import("./requesty-provider.js").then((m) => m.RequestyProvider),
  { REQUESTY_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.OPPER,
  () => import("./opper-provider.js").then((m) => m.OpperProvider),
  { OPPER_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.CHEAPER_INFERENCE,
  () => import("./cheaperinference-provider.js").then((m) => m.CheaperInferenceProvider),
  { CHEAPER_INFERENCE_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.API_ROUTE,
  () => import("./api-route-provider.js").then((m) => m.APIRouteProvider),
  { API_ROUTE_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.RUNCRATE,
  () => import("./runcrate-provider.js").then((m) => m.RuncrateProvider),
  { RUNCRATE_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.STANDARD_COMPUTE,
  () => import("./standardcompute-provider.js").then((m) => m.StandardComputeProvider),
  { STANDARDCOMPUTE_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.UBERLLM,
  () => import("./uberllm-provider.js").then((m) => m.UberLLMProvider),
  { UBERLLM_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.MORSE,
  () => import("./morse-provider.js").then((m) => m.MorseProvider),
  { MORSE_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.ATLARA,
  () => import("./atlara-provider.js").then((m) => m.AtlaraProvider),
  { ATLARA_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.BF16,
  () => import("./bf16-provider.js").then((m) => m.BF16Provider),
  { BF16_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.KUNAVO,
  () => import("./kunavo-provider.js").then((m) => m.KunavoProvider),
  { KUNAVO_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.TRUSTEDROUTER,
  () =>
    import("./trustedrouter-provider.js").then((m) => m.TrustedRouterProvider),
  { TRUSTEDROUTER_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.AIGROW,
  () => import("./aigrow-provider.js").then((m) => m.AigrowProvider),
  { AIGROW_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.SIDEHOP,
  () => import("./sidehop-provider.js").then((m) => m.SidehopProvider),
  { SIDEHOP_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.QUICKSILVERPRO,
  () =>
    import("./quicksilverpro-provider.js").then(
      (m) => m.QuickSilverProProvider
    ),
  { QUICKSILVERPRO_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.TOGETHER,
  () => import("./together-provider.js").then((m) => m.TogetherProvider),
  { TOGETHER_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.ALIBABA,
  () => import("./alibaba-provider.js").then((m) => m.AlibabaProvider),
  { DASHSCOPE_API_KEY: "" },
  { DASHSCOPE_BASE_URL: "", DASHSCOPE_REGION: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.BYTEPLUS,
  () => import("./byteplus-provider.js").then((m) => m.BytePlusProvider),
  { BYTEPLUS_ARK_API_KEY: "" },
  { BYTEPLUS_ARK_BASE_URL: BYTEPLUS_DEFAULT_BASE_URL }
);
registerBuiltinProvider(
  PROVIDER_IDS.CEREBRAS,
  () => import("./cerebras-provider.js").then((m) => m.CerebrasProvider),
  { CEREBRAS_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.EVOLINK,
  () => import("./evolink-provider.js").then((m) => m.EvolinkProvider),
  { EVOLINK_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.GMI,
  () => import("./gmi-provider.js").then((m) => m.GMIProvider),
  { GMI_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.META,
  () => import("./meta-provider.js").then((m) => m.MetaProvider),
  { META_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.COHERE,
  () => import("./cohere-provider.js").then((m) => m.CohereProvider),
  { COHERE_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.VOYAGE,
  () => import("./voyage-provider.js").then((m) => m.VoyageProvider),
  { VOYAGE_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.JINA,
  () => import("./jina-provider.js").then((m) => m.JinaProvider),
  { JINA_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.ASSETFEED,
  () => import("./assetfeed-provider.js").then((m) => m.AssetFeedProvider),
  { ASSETFEED_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.DEEPSEEK,
  () => import("./deepseek-provider.js").then((m) => m.DeepSeekProvider),
  { DEEPSEEK_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.XAI,
  () => import("./xai-provider.js").then((m) => m.XAIProvider),
  { XAI_API_KEY: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.AZURE_OPENAI,
  () => import("./azure-openai-provider.js").then((m) => m.AzureOpenAIProvider),
  { AZURE_OPENAI_API_KEY: "", AZURE_OPENAI_ENDPOINT: "" },
  { AZURE_OPENAI_DEPLOYMENTS: "", AZURE_OPENAI_API_VERSION: "", AZURE_SPEECH_REGION: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.BEDROCK,
  () => import("./bedrock-provider.js").then((m) => m.BedrockProvider),
  { BEDROCK_ACCESS_KEY_ID: "", BEDROCK_SECRET_ACCESS_KEY: "" },
  { BEDROCK_SESSION_TOKEN: "", BEDROCK_REGION: "", BEDROCK_MODEL_IDS: "" }
);
registerBuiltinProvider(
  PROVIDER_IDS.HUGGINGFACE,
  () => import("./huggingface-provider.js").then((m) => m.HuggingFaceProvider),
  { HF_TOKEN: "" }
);

const _envProcess =
  typeof process !== "undefined"
    ? process
    : { env: {} as Record<string, string | undefined> };
const _cloudProfile = isCloudProfileActive(
  _envProcess.env[CLOUD_PROFILE_ENV],
  _envProcess.env[NODE_ENV_VAR]
);

registerBuiltinProvider(
  PROVIDER_IDS.GEMINI_VERTEX,
  () => import("./gemini-vertex-provider.js").then((m) => m.GeminiVertexProvider),
  { GOOGLE_CLOUD_PROJECT: "", _allowApplicationDefault: !_cloudProfile },
  {
    GOOGLE_CLOUD_LOCATION: "",
    GOOGLE_VERTEX_CREDENTIALS: "",
    GOOGLE_VERTEX_API_KEY: ""
  },
  { displayName: "Gemini (Google Cloud)" }
);

if (!_cloudProfile) {
  registerBuiltinProvider(
    PROVIDER_IDS.OLLAMA,
    () => import("./ollama-provider.js").then((m) => m.OllamaProvider),
    {},
    {
      OLLAMA_API_URL: OLLAMA_DEFAULT_URL,
      OLLAMA_CONTEXT_LENGTH: "",
      OLLAMA_KEEP_ALIVE: ""
    },
    { access: "local_service", displayName: "Ollama" }
  );
  registerBuiltinProvider(
    PROVIDER_IDS.LMSTUDIO,
    () => import("./lmstudio-provider.js").then((m) => m.LMStudioProvider),
    {},
    {
      LMSTUDIO_API_URL: LMSTUDIO_DEFAULT_URL,
      LMSTUDIO_API_KEY: "lm-studio"
    },
    { access: "local_service", displayName: "LM Studio" }
  );
  registerBuiltinProvider(
    PROVIDER_IDS.LLAMA_CPP,
    () => import("./llama-provider.js").then((m) => m.LlamaProvider),
    { LLAMA_CPP_URL: "" },
    { LLAMA_API_KEY: "", LLAMA_CPP_CONTEXT_LENGTH: "" },
    { access: "local_service", displayName: "llama.cpp server" }
  );
  registerBuiltinProvider(
    PROVIDER_IDS.NODE_LLAMA_CPP,
    () => import("./node-llama-cpp-provider.js").then((m) => m.NodeLlamaCppProvider),
    {},
    {
      NODE_LLAMA_CPP_MODELS_DIR: "",
      NODE_LLAMA_CPP_GPU_BACKEND: "",
      MODEL_FOLDERS: ""
    },
    { access: "in_process", displayName: "llama.cpp local" }
  );
  registerBuiltinProvider(
    PROVIDER_IDS.STABLE_DIFFUSION_CPP,
    () => import("./sdcpp-provider.js").then((m) => m.StableDiffusionCppProvider),
    {},
    { SD_CPP_SERVER_PATH: "", MODEL_FOLDERS: "" },
    { access: "local_service", displayName: "stable-diffusion.cpp" }
  );
  registerBuiltinProvider(
    PROVIDER_IDS.ACESTEP,
    () => import("./acestep-provider.js").then((m) => m.AceStepProvider),
    {},
    {
      ACESTEP_SERVER_PATH: "",
      ACESTEP_MODELS_DIR: "",
      ACESTEP_SERVER_URL: "",
      ACESTEP_KEEP_LOADED: ""
    },
    { access: "local_service", displayName: "ACE-Step" }
  );
  registerBuiltinProvider(
    PROVIDER_IDS.WANGP,
    () => import("./wan2gp-provider.js").then((m) => m.Wan2GPProvider),
    {},
    { WAN2GP_MCP_URL: "", WAN2GP_MCP_TOKEN: "" },
    { access: "local_service", displayName: "Wan2GP" }
  );
  registerBuiltinProvider(
    PROVIDER_IDS.VLLM,
    () => import("./vllm-provider.js").then((m) => m.VLLMProvider),
    { VLLM_BASE_URL: "" },
    { VLLM_API_KEY: "sk-no-key-required" },
    { access: "local_service", displayName: "vLLM" }
  );
  registerBuiltinProvider(
    BROWSER_PROVIDER_ID,
    () => import("./browser-provider.js").then((m) => m.BrowserProvider),
    {},
    { CHROME_PATH: "" },
    { access: "local_service", displayName: "Browser (Chrome CDP)" }
  );
}

registerBuiltinProvider(
  PROVIDER_IDS.FAKE,
  () => import("./fake-provider.js").then((m) => m.FakeProvider),
  {
    includeLanguageModels:
      _envProcess.env["NODETOOL_ENV"] !== "production" &&
      _envProcess.env["NODETOOL_ENABLE_FAKE_PROVIDER"] === "1"
  },
  {},
  { access: "in_process", displayName: "Fake (no-cost test media)" }
);

if (_cloudProfile) {
  for (const id of listBuiltinProviderIds()) {
    if (!isCloudProvider(id)) unregisterBuiltinProvider(id);
  }
} else {
  for (const id of listBuiltinProviderIds()) {
    if (!isSelfServeProvider(id)) unregisterBuiltinProvider(id);
  }
}
