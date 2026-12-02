// Complete catalog of all 74 NodeTool providers (all 72 PROVIDER_IDS plus
// CustomOpenAIProvider and PythonProvider) for the QuickJS-ng provider bridge
// experiment.

const R = "../../packages/runtime/dist/providers";
const WC = "../../packages/whisper-cpp/dist";
const TJ = "../../packages/transformers-js-provider/dist";

const BEARER = (k) => `Bearer ${k}`;
const RAW = (k) => k;
const KEY_PREFIX = (k) => `Key ${k}`;

export const FAKE_CDN_ORIGIN = "https://cdn.nodetool-fake.test";

// Valid 3-segment base64url JWT with chatgpt_account_id claim for CodexProvider.
const FAKE_CODEX_JWT =
  "eyJhbGciOiJub25lIn0." +
  "eyJodHRwczovL2FwaS5vcGVuYWkuY29tL2F1dGgiOnsiY2hhdGdwdF9hY2NvdW50X2lkIjoiYWNjdF9mYWtlIn19." +
  "sig";

function compatEntry({
  id,
  exportName,
  file,
  origin,
  model,
  secretKey,
  authHeader = "authorization",
  formatAuth = BEARER,
  protocol = "openai-compat",
  category = "chat-compat",
  hasAuth = true,
  extraKwargs = {},
  routePrefix
}) {
  return {
    id,
    exportName,
    importPath: `${R}/${file}`,
    category,
    suite: "chat",
    protocol,
    origin,
    routePrefix: routePrefix ?? `/compat/${id}`,
    model,
    secretKey,
    hasAuth,
    authHeader,
    formatAuth,
    buildKwargs: (apiKey) => ({
      ...(secretKey ? { [secretKey]: apiKey } : {}),
      ...extraKwargs
    })
  };
}

export const ALL_PROVIDERS = [
  // =========================================================================
  // 1. Original 4 core HTTP chat vendors (deep C1-C7 suite)
  // =========================================================================
  {
    id: "openai",
    exportName: "OpenAIProvider",
    importPath: `${R}/openai-provider.js`,
    category: "chat-sdk",
    suite: "chat",
    protocol: "openai",
    origin: "https://api.openai.com",
    routePrefix: "/openai",
    model: "gpt-4o-mini",
    secretKey: "OPENAI_API_KEY",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    buildKwargs: (apiKey) => ({ OPENAI_API_KEY: apiKey })
  },
  {
    id: "groq",
    exportName: "GroqProvider",
    importPath: `${R}/groq-provider.js`,
    category: "chat-compat",
    suite: "chat",
    protocol: "groq",
    origin: "https://api.groq.com",
    routePrefix: "/groq",
    model: "llama-3.3-70b-versatile",
    secretKey: "GROQ_API_KEY",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    buildKwargs: (apiKey) => ({ GROQ_API_KEY: apiKey })
  },
  {
    id: "anthropic",
    exportName: "AnthropicProvider",
    importPath: `${R}/anthropic-provider.js`,
    category: "chat-sdk",
    suite: "chat",
    protocol: "anthropic",
    origin: "https://api.anthropic.com",
    routePrefix: "/anthropic",
    model: "claude-haiku-4-5",
    secretKey: "ANTHROPIC_API_KEY",
    hasAuth: true,
    authHeader: "x-api-key",
    formatAuth: RAW,
    buildKwargs: (apiKey) => ({ ANTHROPIC_API_KEY: apiKey })
  },
  {
    id: "gemini",
    exportName: "GeminiProvider",
    importPath: `${R}/gemini-provider.js`,
    category: "chat-bespoke",
    suite: "chat",
    protocol: "gemini",
    origin: "https://generativelanguage.googleapis.com",
    routePrefix: "/gemini",
    model: "gemini-2.5-flash",
    secretKey: "GEMINI_API_KEY",
    hasAuth: true,
    authHeader: "x-goog-api-key",
    formatAuth: RAW,
    buildKwargs: (apiKey) => ({ GEMINI_API_KEY: apiKey })
  },

  // =========================================================================
  // 2. OpenAI subclasses & OpenAI-compatible HTTP chat providers (31)
  // =========================================================================
  {
    id: "azure_openai",
    exportName: "AzureOpenAIProvider",
    importPath: `${R}/azure-openai-provider.js`,
    category: "chat-sdk",
    suite: "chat",
    protocol: "openai-compat",
    origin: "https://nodetool-fake.openai.azure.com",
    routePrefix: "/compat/azure_openai",
    model: "gpt-4o-mini",
    secretKey: "AZURE_OPENAI_API_KEY",
    hasAuth: true,
    authHeader: "api-key",
    formatAuth: RAW,
    buildKwargs: (apiKey) => ({
      AZURE_OPENAI_API_KEY: apiKey,
      AZURE_OPENAI_ENDPOINT: "https://nodetool-fake.openai.azure.com"
    })
  },
  {
    id: "codex",
    exportName: "CodexProvider",
    importPath: `${R}/codex-provider.js`,
    category: "chat-bespoke",
    suite: "chat",
    protocol: "codex-responses",
    origin: "https://chatgpt.com",
    routePrefix: "/codex",
    model: "gpt-5.1-codex",
    secretKey: "CODEX_ACCESS_TOKEN",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    defaultApiKey: FAKE_CODEX_JWT,
    buildKwargs: (apiKey) => ({ CODEX_ACCESS_TOKEN: apiKey })
  },
  compatEntry({
    id: "aki",
    exportName: "AkiProvider",
    file: "aki-provider.js",
    origin: "https://aki.io",
    model: "aki-chat-1",
    secretKey: "AKI_API_KEY"
  }),
  compatEntry({
    id: "alibaba",
    exportName: "AlibabaProvider",
    file: "alibaba-provider.js",
    origin: "https://dashscope-intl.aliyuncs.com",
    model: "qwen-plus",
    secretKey: "DASHSCOPE_API_KEY"
  }),
  compatEntry({
    id: "api_route",
    exportName: "APIRouteProvider",
    file: "api-route-provider.js",
    origin: "https://global.api-route.com",
    model: "gpt-4o-mini",
    secretKey: "API_ROUTE_API_KEY"
  }),
  compatEntry({
    id: "atlascloud",
    exportName: "AtlasCloudProvider",
    file: "atlascloud-provider.js",
    origin: "https://api.atlascloud.ai",
    model: "atlas-chat-1",
    secretKey: "ATLASCLOUD_API_KEY"
  }),
  compatEntry({
    id: "byteplus",
    exportName: "BytePlusProvider",
    file: "byteplus-provider.js",
    origin: "https://ark.ap-southeast.bytepluses.com",
    model: "seed-1-6",
    secretKey: "BYTEPLUS_ARK_API_KEY"
  }),
  compatEntry({
    id: "cerebras",
    exportName: "CerebrasProvider",
    file: "cerebras-provider.js",
    origin: "https://api.cerebras.ai",
    model: "llama-3.3-70b",
    secretKey: "CEREBRAS_API_KEY"
  }),
  compatEntry({
    id: "cheaperinference",
    exportName: "CheaperInferenceProvider",
    file: "cheaperinference-provider.js",
    origin: "https://api.cheaperinference.com",
    model: "ci-chat-1",
    secretKey: "CHEAPER_INFERENCE_API_KEY"
  }),
  compatEntry({
    id: "custom_openai",
    exportName: "CustomOpenAIProvider",
    file: "custom-openai-provider.js",
    origin: "https://custom-llm.nodetool-fake.test",
    model: "custom-model-1",
    secretKey: "CUSTOM_API_KEY",
    extraKwargs: {
      _providerId: "custom:fake",
      _baseUrlKey: "CUSTOM_BASE_URL",
      _apiKeyKey: "CUSTOM_API_KEY",
      CUSTOM_BASE_URL: "https://custom-llm.nodetool-fake.test/v1"
    }
  }),
  compatEntry({
    id: "deepseek",
    exportName: "DeepSeekProvider",
    file: "deepseek-provider.js",
    origin: "https://api.deepseek.com",
    model: "deepseek-chat",
    secretKey: "DEEPSEEK_API_KEY"
  }),
  compatEntry({
    id: "evolink",
    exportName: "EvolinkProvider",
    file: "evolink-provider.js",
    origin: "https://direct.evolink.ai",
    model: "evolink-chat-1",
    secretKey: "EVOLINK_API_KEY"
  }),
  compatEntry({
    id: "gmi",
    exportName: "GMIProvider",
    file: "gmi-provider.js",
    origin: "https://api.gmi-serving.com",
    model: "gmi-chat-1",
    secretKey: "GMI_API_KEY"
  }),
  compatEntry({
    id: "llama_cpp",
    exportName: "LlamaProvider",
    file: "llama-provider.js",
    category: "local-http",
    origin: "http://127.0.0.1:18080",
    model: "local-gguf",
    secretKey: "LLAMA_API_KEY",
    extraKwargs: { LLAMA_CPP_URL: "http://127.0.0.1:18080" }
  }),
  compatEntry({
    id: "lmstudio",
    exportName: "LMStudioProvider",
    file: "lmstudio-provider.js",
    category: "local-http",
    origin: "http://127.0.0.1:1234",
    model: "lmstudio-local",
    secretKey: "LMSTUDIO_API_KEY",
    extraKwargs: { LMSTUDIO_API_URL: "http://127.0.0.1:1234" }
  }),
  compatEntry({
    id: "meta",
    exportName: "MetaProvider",
    file: "meta-provider.js",
    category: "chat-sdk",
    protocol: "meta-responses",
    origin: "https://api.meta.ai",
    routePrefix: "/meta",
    model: "muse-spark-1.3",
    secretKey: "META_API_KEY"
  }),
  compatEntry({
    id: "minimax",
    exportName: "MinimaxProvider",
    file: "minimax-provider.js",
    origin: "https://api.minimax.io",
    model: "MiniMax-M2.5",
    secretKey: "MINIMAX_API_KEY"
  }),
  compatEntry({
    id: "mistral",
    exportName: "MistralProvider",
    file: "mistral-provider.js",
    origin: "https://api.mistral.ai",
    model: "mistral-small-latest",
    secretKey: "MISTRAL_API_KEY"
  }),
  compatEntry({
    id: "moonshot",
    exportName: "MoonshotProvider",
    file: "moonshot-provider.js",
    origin: "https://api.moonshot.ai",
    model: "kimi-k2-0905-preview",
    secretKey: "KIMI_API_KEY"
  }),
  compatEntry({
    id: "morse",
    exportName: "MorseProvider",
    file: "morse-provider.js",
    origin: "https://inference.trymorse.ai",
    model: "morse-chat-1",
    secretKey: "MORSE_API_KEY"
  }),
  compatEntry({
    id: "openrouter",
    exportName: "OpenRouterProvider",
    file: "openrouter-provider.js",
    origin: "https://openrouter.ai",
    model: "openai/gpt-4o-mini",
    secretKey: "OPENROUTER_API_KEY"
  }),
  compatEntry({
    id: "opper",
    exportName: "OpperProvider",
    file: "opper-provider.js",
    origin: "https://api.opper.ai",
    model: "opper/chat-1",
    secretKey: "OPPER_API_KEY"
  }),
  compatEntry({
    id: "requesty",
    exportName: "RequestyProvider",
    file: "requesty-provider.js",
    origin: "https://router.requesty.ai",
    model: "openai/gpt-4o-mini",
    secretKey: "REQUESTY_API_KEY"
  }),
  compatEntry({
    id: "runcrate",
    exportName: "RuncrateProvider",
    file: "runcrate-provider.js",
    origin: "https://api.runcrate.ai",
    model: "runcrate-chat-1",
    secretKey: "RUNCRATE_API_KEY"
  }),
  compatEntry({
    id: "sarvam",
    exportName: "SarvamProvider",
    file: "sarvam-provider.js",
    origin: "https://api.sarvam.ai",
    model: "sarvam-m",
    secretKey: "SARVAM_API_KEY",
    authHeader: "api-subscription-key",
    formatAuth: RAW
  }),
  compatEntry({
    id: "standardcompute",
    exportName: "StandardComputeProvider",
    file: "standardcompute-provider.js",
    origin: "https://api.stdcmpt.com",
    model: "stdcmpt-chat-1",
    secretKey: "STANDARDCOMPUTE_API_KEY"
  }),
  compatEntry({
    id: "together",
    exportName: "TogetherProvider",
    file: "together-provider.js",
    origin: "https://api.together.xyz",
    model: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    secretKey: "TOGETHER_API_KEY"
  }),
  compatEntry({
    id: "uberllm",
    exportName: "UberLLMProvider",
    file: "uberllm-provider.js",
    origin: "https://api.uberllm.dev",
    model: "uberllm-chat-1",
    secretKey: "UBERLLM_API_KEY"
  }),
  compatEntry({
    id: "vllm",
    exportName: "VLLMProvider",
    file: "vllm-provider.js",
    category: "local-http",
    origin: "http://127.0.0.1:18000",
    model: "vllm-local",
    secretKey: "VLLM_API_KEY",
    extraKwargs: { VLLM_BASE_URL: "http://127.0.0.1:18000" }
  }),
  compatEntry({
    id: "xai",
    exportName: "XAIProvider",
    file: "xai-provider.js",
    origin: "https://api.x.ai",
    model: "grok-3-mini",
    secretKey: "XAI_API_KEY"
  }),
  compatEntry({
    id: "zai",
    exportName: "ZaiProvider",
    file: "zai-provider.js",
    origin: "https://api.z.ai",
    model: "glm-4.5",
    secretKey: "ZAI_API_KEY"
  }),

  // =========================================================================
  // 3. Bespoke HTTP chat providers (4: gemini_vertex, bedrock, ollama, nodetool)
  // =========================================================================
  {
    id: "gemini_vertex",
    exportName: "GeminiVertexProvider",
    importPath: `${R}/gemini-vertex-provider.js`,
    category: "chat-bespoke",
    suite: "chat",
    protocol: "gemini",
    origin: "https://aiplatform.googleapis.com",
    routePrefix: "/gemini_vertex",
    model: "gemini-2.5-flash",
    secretKey: "GOOGLE_VERTEX_API_KEY",
    hasAuth: true,
    authHeader: "x-goog-api-key",
    formatAuth: RAW,
    buildKwargs: (apiKey) => ({
      GOOGLE_CLOUD_PROJECT: "nodetool-fake-proj",
      GOOGLE_VERTEX_API_KEY: apiKey,
      GOOGLE_CLOUD_LOCATION: "global",
      _allowApplicationDefault: false
    })
  },
  {
    id: "bedrock",
    exportName: "BedrockProvider",
    importPath: `${R}/bedrock-provider.js`,
    category: "chat-bespoke",
    suite: "chat",
    protocol: "bedrock",
    origin: "https://bedrock-runtime.us-east-1.amazonaws.com",
    routePrefix: "/bedrock",
    model: "anthropic.claude-3-5-haiku-20241022-v1:0",
    secretKey: "BEDROCK_SECRET_ACCESS_KEY",
    hasAuth: false, // SigV4 computed from access key + secret key
    buildKwargs: (apiKey) => ({
      BEDROCK_ACCESS_KEY_ID: "AKIAFAKETESTKEY",
      BEDROCK_SECRET_ACCESS_KEY: apiKey,
      BEDROCK_REGION: "us-east-1"
    })
  },
  {
    id: "ollama",
    exportName: "OllamaProvider",
    importPath: `${R}/ollama-provider.js`,
    category: "local-http",
    suite: "chat",
    protocol: "ollama",
    origin: "http://127.0.0.1:11434",
    routePrefix: "/ollama",
    model: "llama3.2",
    secretKey: null,
    hasAuth: false,
    buildKwargs: () => ({ OLLAMA_API_URL: "http://127.0.0.1:11434" })
  },
  {
    id: "nodetool",
    exportName: "NodetoolProvider",
    importPath: `${R}/nodetool-provider.js`,
    category: "chat-compat",
    suite: "chat",
    protocol: "openai-compat",
    origin: "https://openrouter.ai",
    routePrefix: "/compat/openrouter",
    model: "nodetool/free",
    secretKey: "NODETOOL_PLATFORM_OPENROUTER_KEY",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    buildKwargs: (apiKey) => ({ NODETOOL_PLATFORM_OPENROUTER_KEY: apiKey })
  },

  // =========================================================================
  // 4. Embedding HTTP providers (4)
  // =========================================================================
  {
    id: "cohere",
    exportName: "CohereProvider",
    importPath: `${R}/cohere-provider.js`,
    category: "embedding",
    suite: "embedding",
    protocol: "cohere",
    origin: "https://api.cohere.com",
    routePrefix: "/embed/cohere",
    model: "embed-v4.0",
    secretKey: "COHERE_API_KEY",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    buildKwargs: (apiKey) => ({ COHERE_API_KEY: apiKey })
  },
  {
    id: "voyage",
    exportName: "VoyageProvider",
    importPath: `${R}/voyage-provider.js`,
    category: "embedding",
    suite: "embedding",
    protocol: "voyage",
    origin: "https://api.voyageai.com",
    routePrefix: "/embed/voyage",
    model: "voyage-3.5",
    secretKey: "VOYAGE_API_KEY",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    buildKwargs: (apiKey) => ({ VOYAGE_API_KEY: apiKey })
  },
  {
    id: "jina",
    exportName: "JinaProvider",
    importPath: `${R}/jina-provider.js`,
    category: "embedding",
    suite: "embedding",
    protocol: "jina",
    origin: "https://api.jina.ai",
    routePrefix: "/embed/jina",
    model: "jina-embeddings-v3",
    secretKey: "JINA_API_KEY",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    buildKwargs: (apiKey) => ({ JINA_API_KEY: apiKey })
  },
  {
    id: "assetfeed",
    exportName: "AssetFeedProvider",
    importPath: `${R}/assetfeed-provider.js`,
    category: "embedding",
    suite: "embedding",
    protocol: "assetfeed",
    origin: "https://api.assetfeed.com",
    routePrefix: "/embed/assetfeed",
    model: "assetfeed/assetfeed-embed-v1",
    secretKey: "ASSETFEED_API_KEY",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    buildKwargs: (apiKey) => ({ ASSETFEED_API_KEY: apiKey })
  },

  // =========================================================================
  // 5. Media / Audio / Video / 3D / ASR / MCP HTTP providers (18)
  // =========================================================================
  {
    id: "fal_ai",
    exportName: "FalProvider",
    importPath: `${R}/fal-provider.js`,
    category: "media-http",
    suite: "media",
    mediaOp: "textToImage",
    protocol: "fal_ai",
    origin: "https://queue.fal.run",
    routePrefix: "/media/fal_ai",
    model: "fal-ai/flux/dev",
    secretKey: "FAL_API_KEY",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: KEY_PREFIX,
    buildKwargs: (apiKey) => ({ FAL_API_KEY: apiKey })
  },
  {
    id: "replicate",
    exportName: "ReplicateProvider",
    importPath: `${R}/replicate-provider.js`,
    category: "media-http",
    suite: "media",
    mediaOp: "textToImage",
    // ReplicateProvider intentionally sleeps 20s+45s+90s on HTTP 429; test
    // ApiError parity with HTTP 400 so the suite runs in milliseconds.
    m2Scenario: "400",
    protocol: "replicate",
    origin: "https://api.replicate.com",
    routePrefix: "/media/replicate",
    model: "stability-ai/stable-diffusion-3.5-medium",
    secretKey: "REPLICATE_API_TOKEN",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    buildKwargs: (apiKey) => ({ REPLICATE_API_TOKEN: apiKey })
  },
  {
    id: "elevenlabs",
    exportName: "ElevenLabsProvider",
    importPath: `${R}/elevenlabs-provider.js`,
    category: "media-http",
    suite: "media",
    mediaOp: "textToSpeechEncoded",
    protocol: "elevenlabs",
    origin: "https://api.elevenlabs.io",
    routePrefix: "/media/elevenlabs",
    model: "eleven_multilingual_v2",
    secretKey: "ELEVENLABS_API_KEY",
    hasAuth: true,
    authHeader: "xi-api-key",
    formatAuth: RAW,
    buildKwargs: (apiKey) => ({ ELEVENLABS_API_KEY: apiKey })
  },
  {
    id: "huggingface",
    exportName: "HuggingFaceProvider",
    importPath: `${R}/huggingface-provider.js`,
    category: "media-http",
    suite: "media",
    mediaOp: "hfCallEndpointImage",
    protocol: "huggingface",
    origin: "https://router.huggingface.co",
    routePrefix: "/media/huggingface",
    model: "black-forest-labs/FLUX.1-schnell",
    secretKey: "HF_TOKEN",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    buildKwargs: (apiKey) => ({ HF_TOKEN: apiKey })
  },
  {
    id: "kie",
    exportName: "KieProvider",
    importPath: `${R}/kie-provider.js`,
    category: "media-http",
    suite: "media",
    mediaOp: "textToImage",
    protocol: "kie",
    origin: "https://api.kie.ai",
    routePrefix: "/media/kie",
    model: "bytedance/seedream-v4-text-to-image",
    secretKey: "KIE_API_KEY",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    buildKwargs: (apiKey) => ({ KIE_API_KEY: apiKey })
  },
  {
    id: "comfy_cloud",
    exportName: "ComfyCloudProvider",
    importPath: `${R}/comfy-cloud-provider.js`,
    category: "media-http",
    suite: "media",
    mediaOp: "textToImage",
    protocol: "comfy_cloud",
    origin: "https://api.comfy.org",
    routePrefix: "/media/comfy_cloud",
    model: "bfl/flux-2-pro",
    secretKey: "COMFY_API_KEY",
    hasAuth: true,
    authHeader: "x-api-key",
    formatAuth: RAW,
    buildKwargs: (apiKey) => ({ COMFY_API_KEY: apiKey })
  },
  {
    id: "topaz",
    exportName: "TopazProvider",
    importPath: `${R}/topaz-provider.js`,
    category: "media-http",
    suite: "media",
    mediaOp: "upscaleImage",
    protocol: "topaz",
    origin: "https://api.topazlabs.com",
    routePrefix: "/media/topaz",
    model: "topaz/image/enhance/Standard V2",
    secretKey: "TOPAZ_API_KEY",
    hasAuth: true,
    authHeader: "x-api-key",
    formatAuth: RAW,
    buildKwargs: (apiKey) => ({ TOPAZ_API_KEY: apiKey })
  },
  {
    id: "reve",
    exportName: "ReveProvider",
    importPath: `${R}/reve-provider.js`,
    category: "media-http",
    suite: "media",
    mediaOp: "textToImage",
    protocol: "reve",
    origin: "https://api.reve.com",
    routePrefix: "/media/reve",
    model: "reve-create",
    secretKey: "REVE_API_KEY",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    buildKwargs: (apiKey) => ({ REVE_API_KEY: apiKey })
  },
  {
    id: "higgsfield",
    exportName: "HiggsfieldProvider",
    importPath: `${R}/higgsfield-provider.js`,
    category: "media-http",
    suite: "media",
    mediaOp: "textToImage",
    protocol: "higgsfield",
    origin: "https://api.higgsfield.ai",
    routePrefix: "/media/higgsfield",
    model: "higgsfield-ai/soul/v2/standard",
    secretKey: "HIGGSFIELD_API_KEY_SECRET",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: (k) => `Key hf-id:${k}`,
    buildKwargs: (apiKey) => ({
      HIGGSFIELD_API_KEY_ID: "hf-id",
      HIGGSFIELD_API_KEY_SECRET: apiKey
    })
  },
  {
    id: "useapi",
    exportName: "UseapiProvider",
    importPath: `${R}/useapi-provider.js`,
    category: "media-http",
    suite: "media",
    mediaOp: "textToImage",
    protocol: "useapi",
    origin: "https://api.useapi.net",
    routePrefix: "/media/useapi",
    model: "google-flow/nano-banana-2",
    secretKey: "USEAPI_API_TOKEN",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    buildKwargs: (apiKey) => ({ USEAPI_API_TOKEN: apiKey })
  },
  {
    id: "vgenv",
    exportName: "VgenvProvider",
    importPath: `${R}/vgenv-provider.js`,
    category: "media-http",
    suite: "media",
    mediaOp: "textToVideo",
    protocol: "vgenv",
    origin: "https://api.vgenv.com",
    routePrefix: "/media/vgenv",
    model: "minimax/h3-fast",
    secretKey: "VGENV_API_KEY",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    buildKwargs: (apiKey) => ({ VGENV_API_KEY: apiKey })
  },
  {
    id: "toapis",
    exportName: "ToapisProvider",
    importPath: `${R}/toapis-provider.js`,
    category: "media-http",
    suite: "media",
    mediaOp: "textToImage",
    protocol: "toapis",
    origin: "https://toapis.com",
    routePrefix: "/media/toapis",
    model: "gpt-image-2",
    secretKey: "TOAPIS_API_KEY",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    buildKwargs: (apiKey) => ({ TOAPIS_API_KEY: apiKey })
  },
  {
    id: "kling",
    exportName: "KlingProvider",
    importPath: `${R}/kling-provider.js`,
    category: "media-http",
    suite: "media",
    mediaOp: "textToImage",
    protocol: "kling",
    origin: "https://api-singapore.klingai.com",
    routePrefix: "/media/kling",
    model: "kling-v3",
    secretKey: "KLING_API_KEY",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    buildKwargs: (apiKey) => ({ KLING_API_KEY: apiKey })
  },
  {
    id: "meshy",
    exportName: "MeshyProvider",
    importPath: `${R}/meshy-provider.js`,
    category: "media-http",
    suite: "media",
    mediaOp: "textTo3D",
    protocol: "meshy",
    origin: "https://api.meshy.ai",
    routePrefix: "/media/meshy",
    model: "meshy-4",
    secretKey: "MESHY_API_KEY",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    ctorOptions: { pollIntervalMs: 10 },
    buildKwargs: (apiKey) => ({ MESHY_API_KEY: apiKey })
  },
  {
    id: "rodin",
    exportName: "RodinProvider",
    importPath: `${R}/rodin-provider.js`,
    category: "media-http",
    suite: "media",
    mediaOp: "textTo3D",
    protocol: "rodin",
    origin: "https://hyperhuman.deemos.com",
    routePrefix: "/media/rodin",
    model: "rodin-sketch",
    secretKey: "RODIN_API_KEY",
    hasAuth: true,
    authHeader: "authorization",
    formatAuth: BEARER,
    ctorOptions: { pollIntervalMs: 10 },
    buildKwargs: (apiKey) => ({ RODIN_API_KEY: apiKey })
  },
  {
    id: "whisper_cpp_server",
    exportName: "WhisperServerProvider",
    importPath: `${WC}/whisper-server-provider.js`,
    category: "local-http",
    suite: "media",
    mediaOp: "asr",
    protocol: "whisper_cpp_server",
    origin: "http://127.0.0.1:18178",
    routePrefix: "/media/whisper_cpp_server",
    model: "default",
    secretKey: null,
    hasAuth: false,
    buildKwargs: () => ({ WHISPER_CPP_SERVER_URL: "http://127.0.0.1:18178" })
  },
  {
    id: "acestep",
    exportName: "AceStepProvider",
    importPath: `${R}/acestep-provider.js`,
    category: "local-http",
    suite: "media",
    mediaOp: "textToMusic",
    protocol: "acestep",
    origin: "http://127.0.0.1:18001",
    routePrefix: "/media/acestep",
    model: "acestep-v15-turbo-Q8_0.gguf",
    secretKey: null,
    hasAuth: false,
    ctorOptions: { pollIntervalMs: 10 },
    buildKwargs: () => ({ ACESTEP_SERVER_URL: "http://127.0.0.1:18001" })
  },
  {
    id: "wangp",
    exportName: "Wan2GPProvider",
    importPath: `${R}/wan2gp-provider.js`,
    category: "local-http",
    suite: "media",
    mediaOp: "textToVideo",
    protocol: "wangp",
    origin: "http://127.0.0.1:18002",
    routePrefix: "/media/wangp",
    model: "wan2.1_t2v",
    secretKey: "WAN2GP_MCP_TOKEN",
    hasAuth: false,
    buildKwargs: (apiKey) => ({
      WAN2GP_MCP_URL: "http://127.0.0.1:18002/mcp",
      WAN2GP_MCP_TOKEN: apiKey
    })
  },

  // =========================================================================
  // 6. In-process pure-JS provider (1)
  // =========================================================================
  {
    id: "fake",
    exportName: "FakeProvider",
    importPath: `${R}/fake-provider.js`,
    category: "in-process-js",
    suite: "fake",
    protocol: "none",
    origin: null,
    routePrefix: null,
    model: "fake-model-v1",
    secretKey: null,
    hasAuth: false,
    buildKwargs: () => ({ includeLanguageModels: true, toolCallsPerTool: 1 })
  },

  // =========================================================================
  // 7. Subprocess CLI / Local Daemon providers (4)
  // =========================================================================
  {
    id: "claude_agent_sdk",
    exportName: "ClaudeAgentProvider",
    importPath: `${R}/claude-agent-provider.js`,
    category: "subprocess",
    suite: "subprocess-probe",
    protocol: "subprocess",
    origin: null,
    routePrefix: null,
    model: "sonnet",
    secretKey: null,
    hasAuth: false,
    expectedBlocker: "Wired via Option B __hostProcess (verified live in run-claude-agent-live.mjs & S1-S5)",
    buildKwargs: () => ({})
  },
  {
    id: "antigravity",
    exportName: "AntigravityProvider",
    importPath: `${R}/antigravity-provider.js`,
    category: "subprocess",
    suite: "subprocess-probe",
    protocol: "acp-subprocess",
    origin: null,
    routePrefix: null,
    model: "gemini-2.5-pro",
    secretKey: null,
    hasAuth: false,
    expectedBlocker: "Needs Option B __hostProcess + __hostHttp wiring in acp-session.ts / antigravity-provider.ts",
    buildKwargs: () => ({})
  },
  {
    id: "copilot",
    exportName: "CopilotProvider",
    importPath: `${R}/copilot-provider.js`,
    category: "subprocess",
    suite: "subprocess-probe",
    protocol: "acp-subprocess",
    origin: null,
    routePrefix: null,
    model: "gpt-4.1",
    secretKey: null,
    hasAuth: false,
    expectedBlocker: "Needs Option B __hostProcess + __hostHttp wiring in acp-session.ts",
    buildKwargs: () => ({})
  },
  {
    id: "stable_diffusion_cpp",
    exportName: "StableDiffusionCppProvider",
    importPath: `${R}/sdcpp-provider.js`,
    category: "subprocess",
    suite: "subprocess-probe",
    protocol: "daemon-subprocess",
    origin: null,
    routePrefix: null,
    model: "sdxl-turbo",
    secretKey: null,
    hasAuth: false,
    expectedBlocker: "Needs Option B __hostProcess wiring in sdcpp-server.ts (or remote URL mode)",
    buildKwargs: () => ({})
  },

  // =========================================================================
  // 8. Chrome extension bridge providers (4)
  // =========================================================================
  {
    id: "dreamina",
    exportName: "DreaminaProvider",
    importPath: `${R}/dreamina-provider.js`,
    category: "chrome-extension",
    suite: "extension-probe",
    protocol: "chrome-extension",
    origin: null,
    routePrefix: null,
    model: "dreamina/seedream-4.0",
    secretKey: null,
    hasAuth: false,
    expectedBlocker: "Requires Chrome extension CDP bridge (@nodetool-ai/browser)",
    buildKwargs: () => ({})
  },
  {
    id: "chatgpt",
    exportName: "ChatGPTProvider",
    importPath: `${R}/chatgpt-provider.js`,
    category: "chrome-extension",
    suite: "extension-probe",
    protocol: "chrome-extension",
    origin: null,
    routePrefix: null,
    model: "chatgpt-web",
    secretKey: null,
    hasAuth: false,
    expectedBlocker: "Requires Chrome extension CDP bridge (@nodetool-ai/browser)",
    buildKwargs: () => ({})
  },
  {
    id: "gemini_web",
    exportName: "GeminiWebProvider",
    importPath: `${R}/gemini-web-provider.js`,
    category: "chrome-extension",
    suite: "extension-probe",
    protocol: "chrome-extension",
    origin: null,
    routePrefix: null,
    model: "gemini-web",
    secretKey: null,
    hasAuth: false,
    expectedBlocker: "Requires Chrome extension CDP bridge (@nodetool-ai/browser)",
    buildKwargs: () => ({})
  },
  {
    id: "google_flow",
    exportName: "GoogleFlowProvider",
    importPath: `${R}/google-flow-provider.js`,
    category: "chrome-extension",
    suite: "extension-probe",
    protocol: "chrome-extension",
    origin: null,
    routePrefix: null,
    model: "google-flow/veo-3",
    secretKey: null,
    hasAuth: false,
    expectedBlocker: "Requires Chrome extension CDP bridge (@nodetool-ai/browser)",
    buildKwargs: () => ({})
  },

  // =========================================================================
  // 9. Native N-API addon / Python stdio bridge providers (4)
  // =========================================================================
  {
    id: "node_llama_cpp",
    exportName: "NodeLlamaCppProvider",
    importPath: `${R}/node-llama-cpp-provider.js`,
    category: "in-process-native",
    suite: "native-probe",
    protocol: "native-addon",
    origin: null,
    routePrefix: null,
    model: "local.gguf",
    secretKey: null,
    hasAuth: false,
    expectedBlocker: "Requires native N-API addon (node-llama-cpp) + filesystem GGUF scan",
    buildKwargs: () => ({})
  },
  {
    id: "whisper_cpp",
    exportName: "WhisperCppProvider",
    importPath: `${WC}/whisper-cpp-provider.js`,
    category: "in-process-native",
    suite: "native-probe",
    protocol: "native-addon",
    origin: null,
    routePrefix: null,
    model: "base.en",
    secretKey: null,
    hasAuth: false,
    expectedBlocker: "Requires native N-API addon (@fugood/whisper.node) + filesystem model discovery",
    buildKwargs: () => ({})
  },
  {
    id: "transformers_js",
    exportName: "TransformersJsProvider",
    importPath: `${TJ}/transformers-js-provider.js`,
    category: "in-process-native",
    suite: "native-probe",
    protocol: "native-addon",
    origin: null,
    routePrefix: null,
    model: "Xenova/all-MiniLM-L6-v2",
    secretKey: null,
    hasAuth: false,
    expectedBlocker: "Requires onnxruntime-node native N-API addon / @huggingface/transformers",
    buildKwargs: () => ({})
  },
  {
    id: "python",
    exportName: "PythonProvider",
    importPath: `${R}/python-provider.js`,
    category: "in-process-native",
    suite: "native-probe",
    protocol: "python-stdio",
    origin: null,
    routePrefix: null,
    model: "python-model",
    secretKey: null,
    hasAuth: false,
    expectedBlocker: "Requires PythonStdioBridge (MsgPack over stdio to local Python worker)",
    buildKwargs: () => ({ _id: "python-test" })
  }
];

export const PROVIDERS_BY_ID = Object.fromEntries(
  ALL_PROVIDERS.map((p) => [p.id, p])
);
