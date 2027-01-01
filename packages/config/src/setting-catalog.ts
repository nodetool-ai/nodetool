/**
 * The setting catalog — every configuration knob NodeTool ships, with its
 * group, description, allowed values, and whether it holds a credential.
 *
 * It lives in `config` rather than in the server because two packages need the
 * same table and neither can import the other: the tRPC settings router reads
 * it to answer `settings.list`, and the `settings` capability module reads it
 * to decide what sandboxed code may see and change. A capability that had to
 * guess whether `OPENAI_API_KEY` is a secret would guess from the name, which
 * is how a credential ends up in a model's context.
 *
 * Definitions only. Reading a value needs the database (`Setting`), which is
 * above this package — `getSetting()` in the server's `settings-registry.ts`
 * does that half.
 */

export interface SettingCatalogEntry {
  packageName: string;
  envVar: string;
  group: string;
  description: string;
  enum?: string[];
  isSecret?: boolean;
  /**
   * The value names something on the server's own disk. `executable` is a
   * program NodeTool later starts, `path` a file or directory it reads or
   * writes. Changing either from an agent always asks the user, and on a
   * shared server an executable comes only from the operator's environment.
   */
  hostPath?: "executable" | "path";
}

const catalog: SettingCatalogEntry[] = [];

/** Register a definition. First registration of an env var wins. */
function registerSettingDefinition(def: SettingCatalogEntry): void {
  if (!catalog.some((s) => s.envVar === def.envVar)) {
    catalog.push(def);
  }
}

/** Every registered definition, in registration order. */
export function settingCatalog(): SettingCatalogEntry[] {
  return catalog;
}

/** One definition by env var, or undefined when nothing registered it. */
export function settingDefinition(
  envVar: string
): SettingCatalogEntry | undefined {
  return catalog.find((s) => s.envVar === envVar);
}

// ── Default settings (ported from nodetool/config/settings.py) ────

function s(
  envVar: string,
  group: string,
  description: string,
  enumValues?: string[]
): void {
  registerSettingDefinition({
    packageName: "nodetool",
    envVar,
    group,
    description,
    enum: enumValues
  });
}

/** Mark registered settings as naming something on the server's disk. */
function markHostPath(
  kind: NonNullable<SettingCatalogEntry["hostPath"]>,
  envVars: readonly string[]
): void {
  for (const envVar of envVars) {
    const def = settingDefinition(envVar);
    if (def === undefined) {
      throw new Error(`markHostPath: ${envVar} is not in the setting catalog`);
    }
    def.hostPath = kind;
  }
}
function sec(envVar: string, group: string, description: string): void {
  registerSettingDefinition({
    packageName: "nodetool",
    envVar,
    group,
    description,
    isSecret: true
  });
}

// Folders / paths
s(
  "FONT_PATH",
  "Folders",
  "Location of font folder used by image processing nodes like RenderText. If not specified, the system will use default fonts."
);
s(
  "BLENDER_PATH",
  "Folders",
  "Path to the Blender executable used by the nodetool.blender nodes. If not specified, the nodes look for blender on PATH and in the well-known install locations."
);
s(
  "MODEL_FOLDERS",
  "Folders",
  "Extra folders the llama.cpp local and stable-diffusion.cpp providers search for models, subfolders included, such as a ComfyUI models folder. Separate several folders with ; (semicolon). llama.cpp lists every GGUF language model. stable-diffusion.cpp lists single-file .safetensors checkpoints that include their VAE and text encoders, as in ComfyUI's checkpoints folder."
);
s(
  "PROJECTS_DIR",
  "Folders",
  "Folder new projects are created in. Each project gets its own folder here, named after the project. Must be an absolute path to an existing, writable folder. Defaults to ~/NodeTool. Existing projects keep their folders when this changes. Ignored on a production server."
);
s(
  "VECTORSTORE_DB_PATH",
  "Folders",
  "Location of the sqlite-vec vector database file. Used to store and retrieve embeddings for semantic search and RAG applications."
);
s(
  "USERS_FILE",
  "Folders",
  "Path to the users.json registry of API users and hashed bearer tokens. Defaults to ~/.config/nodetool/users.json, or %APPDATA%\\nodetool\\users.json on Windows."
);
s(
  "TRANSFORMERS_JS_CACHE_DIR",
  "TransformersJs",
  "Cache directory for Transformers.js (@huggingface/transformers) model downloads. Defaults to <data-dir>/transformers-js-cache. This is separate from the Python HuggingFace Hub cache because the on-disk layout differs. Restart the backend after changing this setting."
);

s(
  "NODETOOL_EXTERNAL_ASSET_THRESHOLD_BYTES",
  "Folders",
  "Desktop app only: files imported at or above this size, in bytes, stay where they are and the asset references them in place instead of copying them into the asset folder (default: 1073741824, 1 GiB)."
);

s(
  "NODETOOL_VIDEO_PROXY_MIN_SIZE_PX",
  "Folders",
  "Desktop app only: an imported video whose longer side is at least this many pixels gets a smaller all-intra preview proxy, made in the background, so timeline scrubbing seeks fast. Export always reads the original. 0 makes a proxy for every video, a negative value turns background proxies off (default: 1920)."
);

// Autosave
s(
  "AUTOSAVE_ENABLED",
  "Autosave",
  "Enable automatic saving of workflow versions (default: true)",
  ["true", "false"]
);
s(
  "AUTOSAVE_INTERVAL_MINUTES",
  "Autosave",
  "Interval in minutes between automatic workflow autosaves (default: 5, range: 1-60)"
);
s(
  "AUTOSAVE_MIN_INTERVAL_SECONDS",
  "Autosave",
  "Minimum interval in seconds between autosaves to prevent duplicates (default: 30)"
);
s(
  "AUTOSAVE_MAX_VERSIONS_PER_WORKFLOW",
  "Autosave",
  "Maximum number of autosave versions to keep per workflow (default: 20)"
);
s(
  "AUTOSAVE_KEEP_DAYS",
  "Autosave",
  "Number of days to keep autosave versions before cleanup (default: 7)"
);

// Execution
s(
  "MAX_CONCURRENT_JOBS",
  "Execution",
  "Maximum number of workflow runs a single client can execute at once (default: 4). Additional runs are queued and start automatically as running ones finish, preventing provider/API overload."
);
s(
  "MAX_CONCURRENT_RUNS_PER_WORKFLOW",
  "Execution",
  "Maximum number of concurrent runs of the same workflow before additional runs queue (default: 4). Only applies to runs that opt into concurrency (e.g. timeline/sketch generation); canvas runs always stay sequential per workflow. Also bounded by MAX_CONCURRENT_JOBS."
);
s(
  "NODETOOL_PYTHON_ON_DEMAND",
  "Execution",
  "Start the Python worker when a workflow first needs it instead of at server launch (default: false). Python-only providers such as huggingface-local appear once the worker has started. Restart the backend after changing this setting.",
  ["true", "false"]
);
// Agent budgets — the bounds one agent run shares across every loop it starts
// (a chat turn, its sub-agents, an AgentNode it spawns). See A1 in
// docs/plans/agent-system-improvements.md.
s(
  "NODETOOL_AGENT_TURN_COST_CAP_USD",
  "Agents",
  "Ceiling on provider spend for one agent run, in US dollars (default: 5.00). The whole run shares it: sub-agents, background subtasks, and agent nodes reserve against the same cap rather than opening their own. A turn whose worst case would cross it is refused before the call, and the run stops with a message naming the cap. Set it to 0 for no cap at all, which is what a local-only install wants — clearing the value restores the default instead, because an empty setting is indistinguishable from an unset one."
);
s(
  "NODETOOL_AGENT_TURN_DEADLINE_MS",
  "Agents",
  "Wall-clock bound on one agent run, in milliseconds (default: 1800000, i.e. 30 minutes). Checked before every model turn and every tool call, so a run that stalls on a slow provider ends instead of hanging."
);
s(
  "NODETOOL_AGENT_MAX_CONCURRENCY",
  "Agents",
  "Maximum provider conversations an agent run may have open at once (default: 8). Shared by the whole run, so a fan-out of sub-agents inside a fan-out of steps cannot multiply into hundreds of simultaneous calls."
);
s(
  "NODETOOL_AGENT_MAX_TURNS",
  "Agents",
  "Maximum model turns an agent run may make in total (default: 200), counted across every loop it starts. This is the bound that still holds for a local model with no price, where the dollar cap cannot apply."
);
s(
  "NODETOOL_AGENT_UNPRICED_TOKEN_CEILING",
  "Agents",
  "Prompt-token ceiling for a turn on a model the price catalog does not cover (default: 400000). An unpriced model has no worst-case cost to reserve, so admitting it freely would make the dollar cap advisory; this bounds it by size instead. Such turns are counted as unpriced rather than as free spend."
);
// Chat compaction — replacing the earlier turns of a long thread with one
// summary the provider is sent instead. See A4 in
// docs/plans/agent-system-improvements.md.
s(
  "NODETOOL_CHAT_COMPACTION_TOKENS",
  "Agents",
  "Prompt size, in tokens, at which a chat turn summarizes the earlier part of its thread before calling the model. Unset, the threshold is 90% of the model's input window, read from the provider's Models API (Anthropic `max_input_tokens`), then models.dev by provider and model, then a 128000-token fallback. The prompt size is the larger of the provider-reported size of the thread's last call and a local estimate of the messages. A provider that holds the conversation itself (a resumed session, the Claude Agent SDK) is not measured this way; it compacts when it reports that the transcript no longer fits."
);
s(
  "NODETOOL_CHAT_COMPACTION_KEEP_TURNS",
  "Agents",
  "How many of the most recent user turns a compaction leaves verbatim (default: 4). Everything before them becomes the summary. The cut always lands on a user message, so a tool call is never separated from its result."
);
s(
  "NODETOOL_COMPACTION_MODEL",
  "Agents",
  "Model that writes the compaction summary, as `provider/model` or a bare model id on the turn's own provider. Unset, the turn summarizes with the model it is already running. A summarizer that fails leaves the thread uncompacted and the turn runs against the full history."
);
// Provider endpoints
s(
  "VLLM_BASE_URL",
  "vLLM",
  "Base URL for the vLLM OpenAI-compatible server (e.g., http://127.0.0.1:8000, vLLM's default port)."
);
s(
  "OLLAMA_API_URL",
  "Ollama",
  "Base URL of the Ollama server (default: http://127.0.0.1:11434). Set it when Ollama runs on another host or port, for example in WSL, Docker or on another machine."
);
s(
  "COMFY_SERVER_URL",
  "ComfyUI",
  "Address of the ComfyUI running on your computer or network, for example http://127.0.0.1:8188. Comfy workflows run there unless Comfy target says otherwise."
);
s(
  "COMFY_TARGET",
  "ComfyUI",
  "Where Comfy workflows run: cloud (Comfy Cloud), server (the ComfyUI address above) or worker. When empty, they run on the ComfyUI address if one is set, and otherwise on Comfy Cloud.",
  ["cloud", "server", "worker"]
);
s(
  "COMFY_WORKER_URL",
  "ComfyUI",
  "Only for a NodeTool worker that runs ComfyUI on a remote GPU, for example wss://host/ws. Leave it empty for your own ComfyUI."
);
sec(
  "COMFY_WORKER_TOKEN",
  "ComfyUI",
  "Bearer token of the worker in COMFY_WORKER_URL, if that worker requires one."
);
s(
  "OLLAMA_KEEP_ALIVE",
  "Ollama",
  "How long Ollama keeps a model loaded after a request, in Ollama's duration syntax (default: 10m). -1 keeps it loaded, 0 unloads it at once."
);
s(
  "OLLAMA_CONTEXT_LENGTH",
  "Ollama",
  "Context window size (in tokens) for Ollama models. If not set, the provider will query the model for its default context length."
);
s(
  "LLAMA_CPP_URL",
  "LlamaCpp",
  "Base URL for the llama.cpp server (e.g., http://127.0.0.1:8080)."
);
s(
  "LLAMA_CPP_CONTEXT_LENGTH",
  "LlamaCpp",
  "Context size (in tokens) the llama.cpp server was started with (its -c option). The server does not report it, so NodeTool uses this value to budget prompts. Unset, the model's published context window is used."
);
s(
  "NODE_LLAMA_CPP_MODELS_DIR",
  "NodeLlamaCpp",
  "Directory containing local GGUF model files for in-process llama.cpp inference. Defaults to the platform llama.cpp cache directory."
);
s(
  "SD_CPP_SERVER_PATH",
  "StableDiffusionCpp",
  "Path to an sd-server binary for the stable-diffusion.cpp provider. Unset, the provider uses the sd-server the stable-diffusion.cpp package installs, then PATH."
);
s(
  "NODE_LLAMA_CPP_GPU_BACKEND",
  "NodeLlamaCpp",
  "GPU backend for in-process llama.cpp inference. 'auto' lets node-llama-cpp detect the best backend.",
  ["auto", "metal", "cuda", "vulkan", "cpu"]
);
s(
  "LMSTUDIO_API_URL",
  "LMStudio",
  "Base URL for the LM Studio OpenAI-compatible server (e.g., http://localhost:1234)"
);
sec(
  "LMSTUDIO_API_KEY",
  "LMStudio",
  "API key for an LM Studio server that requires authentication. Leave empty for a default LM Studio install."
);
s(
  "CLAUDE_CLI_PATH",
  "ClaudeAgent",
  "Path to the Claude Code CLI (claude) the Claude Agent provider runs. Leave empty to find it on PATH or in the usual install locations (~/.local/bin, ~/.claude/local, Homebrew, npm)."
);
s(
  "DREAMINA_CLI_PATH",
  "Dreamina",
  "Path to the official Dreamina CLI (dreamina-canvas) the Dreamina provider runs. Leave empty to find it on PATH or in ~/.local/bin and ~/bin."
);
s(
  "DREAMINA_CREDIT_LIMIT",
  "Dreamina",
  "Most Dreamina credits one generation may cost. A generation above the limit stops before anything is spent, and the error names its price. Leave empty for 500."
);
s("WHISPER_CPP_MODELS_DIR", "WhisperCpp", "Additional directory containing local ggml whisper.cpp and VAD model files. The Hugging Face hub cache is always scanned.");
s("WHISPER_CPP_GPU_BACKEND", "WhisperCpp", "Backend for in-process whisper.cpp inference. 'auto' uses Metal on macOS, and on Windows and Linux tries the CUDA build, then the Vulkan build, then the default CPU build. Restart the backend after changing this setting.", ["auto", "metal", "cuda", "vulkan", "cpu"]);
s(
  "WAN2GP_MCP_URL",
  "Wan2GP",
  "MCP endpoint of a Wan2GP server you run, for the lib.wan2gp nodes and the wangp provider. Leave empty to use the Wan2GP installed in the Package Manager, then http://127.0.0.1:7866/mcp. A node's own server URL field overrides it."
);
sec(
  "WAN2GP_MCP_TOKEN",
  "Wan2GP",
  "Bearer token for a Wan2GP server behind an authenticating proxy, such as the nodetool-wan2gp combined image. Leave empty for a server on your own machine."
);
s(
  "ACESTEP_SERVER_PATH",
  "AceStep",
  "Path to an ace-server binary from acestep.cpp for music mode. Unset, the acestep provider uses the ace-server the ACE-Step package installs, then PATH."
);
s(
  "ACESTEP_MODELS_DIR",
  "AceStep",
  "Folder of ACE-Step GGUF model files that the local ace-server loads. Unset, the provider uses the folder the ACE-Step package downloads models to."
);
s(
  "ACESTEP_SERVER_URL",
  "AceStep",
  "Address of an ace-server you run on another machine, such as http://192.168.1.20:8080. When set, music mode uses it in place of the local ace-server."
);
s(
  "ACESTEP_KEEP_LOADED",
  "AceStep",
  "Keep every ACE-Step model in memory between generations. Faster, and needs memory for the language model, both DiT models and the VAE at once.",
  ["true", "false"]
);
s(
  "NODETOOL_TORCH_DEVICE",
  "PythonNodes",
  "Device the Python worker runs PyTorch models on: cuda, cuda:N for a specific GPU, mps, or cpu. Unset, the worker picks MPS, then CUDA, then CPU. Restart the backend after changing this setting, because the Python worker reads it at start."
);
s("WHISPER_CPP_SERVER_URL", "WhisperCppServer", "Base URL for a user-run whisper.cpp server (e.g., http://127.0.0.1:8080).");

// NodeSupabase
s(
  "NODE_SUPABASE_URL",
  "NodeSupabase",
  "Supabase project URL used by user-provided nodes (separate from core SUPABASE_URL)"
);
s(
  "NODE_SUPABASE_SCHEMA",
  "NodeSupabase",
  "Optional schema for user/node Supabase tables (defaults to public when unset)"
);
s(
  "NODE_SUPABASE_TABLE_PREFIX",
  "NodeSupabase",
  "Optional prefix applied to user/node Supabase tables to avoid clashes with core tables"
);

// Observability
s(
  "TRACELOOP_ENABLED",
  "Observability",
  "Enable Traceloop OpenLLMetry tracing",
  ["true", "false"]
);
s(
  "TRACELOOP_APP_NAME",
  "Observability",
  "Override the OpenLLMetry application name (defaults to service name)"
);
s(
  "TRACELOOP_BASE_URL",
  "Observability",
  "Override the Traceloop OTLP base URL"
);
s(
  "TRACELOOP_DISABLE_BATCH",
  "Observability",
  "Disable Traceloop batch span processing for local development",
  ["true", "false"]
);

// Library search (docs/plans/library-search.md, D26 and D27). The group is
// not "Search": that one holds the web-search providers.
s(
  "NODETOOL_SEARCH_SEMANTIC",
  "Library Search",
  "Search the library by meaning as well as by words. Needs an embedding model.",
  ["on", "off"]
);
s(
  "NODETOOL_SEARCH_EMBEDDING_PROVIDER",
  "Library Search",
  "Provider of the embedding model for library search, such as transformers_js for the local model or openai."
);
s(
  "NODETOOL_SEARCH_EMBEDDING_MODEL",
  "Library Search",
  "Embedding model for library search, such as Xenova/all-MiniLM-L6-v2. Changing it rebuilds the index in the background."
);
s(
  "NODETOOL_SEARCH_EXCLUDED_PROJECTS",
  "Library Search",
  "Comma-separated project ids whose text is never sent to an embedding model. Their items stay findable by words."
);
s(
  "NODETOOL_SEARCH_DAILY_SPEND_LIMIT",
  "Library Search",
  "Most US dollars hosted models for library search may cost in one day: embeddings, captions and transcripts together. Empty means no limit."
);
s(
  "NODETOOL_SEARCH_CAPTION_MODEL",
  "Library Search",
  "Model that describes images without a prompt so library search finds them by what they show, as provider:model, such as openai:gpt-4o-mini. Empty turns captions off."
);
s(
  "NODETOOL_SEARCH_TRANSCRIPT_MODEL",
  "Library Search",
  "Speech-to-text model that transcribes audio and video for library search, as provider:model, such as openai:whisper-1. Empty turns transcripts off."
);
s(
  "NODETOOL_SEARCH_IMAGE_EMBEDDING_MODEL",
  "Library Search",
  "Model that embeds the images themselves, so a text search and similar items match what a picture shows without a caption. It must embed text into the same space, as provider:model: transformers_js:Xenova/clip-vit-base-patch32 runs locally; jina:jina-clip-v2, voyage:voyage-multimodal-3 and cohere:embed-v4.0 send image files to the provider. Empty turns image vectors off."
);

// Search
s(
  "SERP_PROVIDER",
  "Search",
  "Select which search provider to use for web search operations.",
  [
    "serpapi",
    "dataforseo",
    "brave",
    "apify",
    "openai",
    "gemini",
    "antigravity",
    "codex",
    "claude"
  ]
);
s(
  "MINIMAX_REGION",
  "MiniMax",
  "MiniMax API host: international (api.minimax.io, the default) or china (api.minimax.cn, for keys from platform.minimaxi.com). Applies to chat, image, video, speech and music. Keys are not shared between the two",
  ["international", "china"]
);
s(
  "MINIMAX_IMAGE_REGION",
  "MiniMax",
  "API region for MiniMax H3 image generation. Leave empty to follow MINIMAX_REGION",
  ["international", "china"]
);
s(
  "KIMI_REGION",
  "Kimi",
  "Kimi (Moonshot) API host: international (api.moonshot.ai, the default) or china (api.moonshot.cn). Keys are not shared between the two",
  ["international", "china"]
);
s(
  "KLING_REGION",
  "Kling AI",
  "Kling AI API host: international (api-singapore.klingai.com, the default) or china (api-beijing.klingai.com). Keys are not shared between the two",
  ["international", "china"]
);
s(
  "DASHSCOPE_REGION",
  "Alibaba Cloud",
  "Alibaba Cloud Model Studio region: international (dashscope-intl.aliyuncs.com, Singapore, the default) or china (dashscope.aliyuncs.com, Beijing). Keys are not shared between regions. DASHSCOPE_BASE_URL, when set, takes precedence",
  ["international", "china"]
);
s(
  "HF_ENDPOINT",
  "HF",
  "Hugging Face Hub host for model downloads and Hub searches (default: https://huggingface.co). Set a mirror such as https://hf-mirror.com where huggingface.co is unreachable. Your HF token is sent to this host. Python node downloads read it when the worker starts, so restart the backend after changing it"
);
s(
  "ZAI_REGION",
  "ZAI",
  "Z.ai API host: international (api.z.ai, the default) or china (open.bigmodel.cn). Keys are not shared between the two",
  ["international", "china"]
);
s(
  "ZAI_USE_CODING_PLAN",
  "ZAI",
  "Use Z.AI coding plan endpoint instead of normal endpoint",
  ["true", "false"]
);

// Secrets (value shown as "****" when env var is set, null otherwise)
sec(
  "OPENAI_API_KEY",
  "OpenAI",
  "OpenAI API key for accessing GPT models, GPT-Image, and other OpenAI services. Get yours at https://platform.openai.com/api-keys"
);
sec(
  "OPENROUTER_API_KEY",
  "OpenRouter",
  "OpenRouter API key for accessing multiple AI models through a unified API. Get yours at https://openrouter.ai/settings/keys"
);
s(
  "OPENROUTER_VIDEO_MAX_RESOLUTION",
  "OpenRouter",
  "Highest resolution the OpenRouter provider requests for a video clip: 360p, 480p, 540p, 720p, 768p, 1080p, 2K or 4K (1440p and 2160p are read as 2K and 4K). Leave empty to send the requested resolution unchanged"
);
sec(
  "REQUESTY_API_KEY",
  "Requesty",
  "Requesty API key for accessing multiple AI models through one OpenAI-compatible router. Get yours at https://app.requesty.ai/api-keys"
);
sec(
  "OPPER_API_KEY",
  "Opper",
  "Opper API key for accessing multiple AI models through one EU-hosted OpenAI-compatible gateway. Get yours at https://platform.opper.ai"
);
sec(
  "CHEAPER_INFERENCE_API_KEY",
  "Cheaper Inference",
  "Cheaper Inference API key for accessing multiple AI models through one OpenAI-compatible gateway. Get yours at https://cheaperinference.com/signup"
);
sec(
  "API_ROUTE_API_KEY",
  "API Route",
  "API Route key for hosted OpenAI-compatible chat models. Get yours at https://www.api-route.com/api-keys"
);
sec(
  "RUNCRATE_API_KEY",
  "Runcrate",
  "Runcrate API key for open-weight chat models through an OpenAI-compatible API. Get yours at https://runcrate.ai/dashboard/api-keys"
);
sec(
  "STANDARDCOMPUTE_API_KEY",
  "Standard Compute",
  "Standard Compute API key for open and frontier chat models through an OpenAI-compatible gateway. Get yours at https://standardcompute.com/dashboard/api-keys"
);
sec(
  "UBERLLM_API_KEY",
  "MartLLM",
  "MartLLM (formerly UberLLM) API key for chat and image models through an OpenAI-compatible gateway. Get yours at https://martllm.com/signup?ref=agent:nodetool&next=/dashboard/keys"
);
sec(
  "MORSE_API_KEY",
  "Morse",
  "Morse API key for uncensored and standard open-weight chat models through a private, OpenAI-compatible API. Get yours at https://console.trymorse.ai"
);
sec(
  "ATLARA_API_KEY",
  "Atlara",
  "Atlara API key for open models plus Claude, GPT and Gemini through a local-first, OpenAI-compatible API. Get yours at https://cloud.atlara.ai"
);
sec(
  "BF16_API_KEY",
  "bf16.ai",
  "bf16.ai API key for uncensored open-weight chat models and smart routing through an OpenAI-compatible API. Get yours at https://bf16.ai/dashboard/keys"
);
sec(
  "KUNAVO_API_KEY",
  "Kunavo",
  "Kunavo API key for Claude and GPT chat models. Get yours at https://kunavo.com/app/keys"
);
sec(
  "TRUSTEDROUTER_API_KEY",
  "TrustedRouter",
  "TrustedRouter API key for open and commercial chat models through an OpenAI-compatible router. Get yours at https://trustedrouter.com/console/api-keys?utm_source=nodetool"
);
sec(
  "AIGROW_API_KEY",
  "AIGROW",
  "AIGROW API key for Claude, GPT, Gemini and other chat models through an OpenAI-compatible API. Get yours at https://aigrow.gg/dashboard/api"
);
sec(
  "SIDEHOP_API_KEY",
  "Sidehop",
  "Sidehop API key for open and uncensored chat models through an OpenAI-compatible API. Get yours at https://sidehop.com/dashboard/settings/keys/"
);
sec(
  "QUICKSILVERPRO_API_KEY",
  "QuickSilver Pro",
  "QuickSilver Pro API key for open-weight and commercial chat models through an OpenAI-compatible API. Get yours at https://quicksilverpro.io/dashboard/?utm_source=nodetool"
);
sec(
  "ANTHROPIC_API_KEY",
  "Anthropic",
  "Anthropic API key for accessing Claude models and other Anthropic services. Get yours at https://console.anthropic.com/settings/keys"
);
sec(
  "DASHSCOPE_API_KEY",
  "Alibaba Cloud",
  "Alibaba Cloud Model Studio (DashScope) API key for Qwen chat, Qwen-Image and Wan image generation, Wan video, and Qwen TTS. Get yours at https://modelstudio.console.alibabacloud.com/"
);
s(
  "DASHSCOPE_BASE_URL",
  "Alibaba Cloud",
  "Base URL for Alibaba Cloud Model Studio's OpenAI-compatible endpoint. Overrides DASHSCOPE_REGION. Model Studio keys are region-scoped; set DASHSCOPE_REGION for the Singapore or Beijing endpoint, or this for any other (default: https://dashscope-intl.aliyuncs.com/compatible-mode/v1, the international/Singapore region). Media generation uses the same host's native /api/v1 endpoint"
);
sec(
  "BYTEPLUS_ARK_API_KEY",
  "BytePlus",
  "BytePlus ModelArk API key for Seed chat, Seedream image and Seedance video models. Create one on the API Key Management page of the ModelArk console at https://console.byteplus.com/ark"
);
s(
  "BYTEPLUS_ARK_BASE_URL",
  "BytePlus",
  "Base URL for BytePlus ModelArk. Ark keys are region-scoped; set this to your key's region endpoint (default: https://ark.ap-southeast.bytepluses.com/api/v3, Asia-Pacific)"
);
sec(
  "CEREBRAS_API_KEY",
  "Cerebras",
  "Cerebras API key for accessing fast LLM inference on Cerebras hardware. Get yours at https://cloud.cerebras.ai/"
);
sec(
  "GMI_API_KEY",
  "GMI Cloud",
  "GMI Cloud API key for accessing open-weight LLMs through GMI's OpenAI-compatible inference API. Get yours at https://console.gmicloud.ai/"
);
sec(
  "EVOLINK_API_KEY",
  "Evolink",
  "Evolink API key for reaching GPT, Claude, Gemini, DeepSeek and other models through one gateway, plus Evolink's image and video generation. Get yours at https://docs.evolink.ai"
);
sec(
  "META_API_KEY",
  "Meta AI",
  "Meta AI API key for accessing the Muse Spark models through Meta's OpenAI-compatible API. Get yours at https://dev.meta.ai/"
);
sec(
  "TOGETHER_API_KEY",
  "Together",
  "Together AI API key for accessing open-source LLMs through Together's inference API. Get yours at https://api.together.ai/settings/api-keys"
);
sec(
  "DEEPSEEK_API_KEY",
  "DeepSeek",
  "DeepSeek API key for accessing DeepSeek-V3 chat and DeepSeek-R1 reasoning models. Get yours at https://platform.deepseek.com/api-keys"
);
sec(
  "XAI_API_KEY",
  "xAI",
  "xAI API key for accessing Grok models via xAI's OpenAI-compatible API. Get yours at https://console.x.ai/"
);
sec(
  "AZURE_OPENAI_API_KEY",
  "Azure OpenAI",
  "Azure OpenAI or Microsoft Foundry resource key. Find it under Keys and Endpoint in the Azure portal"
);
sec(
  "AZURE_OPENAI_ENDPOINT",
  "Azure OpenAI",
  "Azure OpenAI or Microsoft Foundry resource endpoint, e.g. https://<resource>.openai.azure.com or https://<resource>.cognitiveservices.azure.com/openai"
);
sec(
  "AZURE_OPENAI_DEPLOYMENTS",
  "Azure OpenAI",
  "Comma-separated deployment names to offer as models, e.g. gpt-5.5,gpt-image-2,whisper. Names containing image, tts or mai-voice, whisper/transcribe or embedding are media models. MAI-Image, MAI-Transcribe and MAI-Voice models use their Microsoft AI routes. Add :chat, :image, :tts, :asr or :embedding to set the kind explicitly"
);
s(
  "AZURE_OPENAI_API_VERSION",
  "Azure OpenAI",
  "Azure OpenAI API version, e.g. 2025-04-01-preview. Leave empty to use the v1 API, which needs no version"
);
s(
  "AZURE_SPEECH_REGION",
  "Azure OpenAI",
  "Region of the Microsoft Foundry resource, e.g. eastus. Needed only for MAI-Voice text-to-speech deployments"
);
sec(
  "BEDROCK_ACCESS_KEY_ID",
  "Amazon Bedrock",
  "AWS access key ID of an IAM user or role allowed to call Amazon Bedrock"
);
sec(
  "BEDROCK_SECRET_ACCESS_KEY",
  "Amazon Bedrock",
  "AWS secret access key that belongs to BEDROCK_ACCESS_KEY_ID"
);
sec(
  "BEDROCK_SESSION_TOKEN",
  "Amazon Bedrock",
  "AWS session token, needed only with temporary credentials"
);
sec(
  "BEDROCK_REGION",
  "Amazon Bedrock",
  "AWS region to call Amazon Bedrock in, e.g. eu-central-1 (default: us-east-1)"
);
s(
  "BEDROCK_MODEL_IDS",
  "Amazon Bedrock",
  "Comma-separated Bedrock model or inference profile IDs to offer, e.g. eu.anthropic.claude-sonnet-4-6. Leave empty to list every model the region offers"
);
sec(
  "GROQ_API_KEY",
  "Groq",
  "Groq API key for accessing ultra-fast LLM inference on Groq's LPU hardware. Get yours at https://console.groq.com/keys"
);
sec(
  "ZAI_API_KEY",
  "ZAI",
  "Z.ai API key for GLM chat, GLM-Image, CogVideoX and GLM-ASR. Get yours at https://z.ai/manage-apikey/apikey-list"
);
sec(
  "MISTRAL_API_KEY",
  "Mistral",
  "Mistral API key for accessing Mistral AI models. Get yours at https://console.mistral.ai/api-keys"
);
sec(
  "KIMI_API_KEY",
  "Kimi",
  "Kimi (Moonshot) API key for accessing Kimi models via the OpenAI-compatible endpoint. Get an international key at https://platform.moonshot.ai/console/api-keys, or a mainland China key at https://platform.moonshot.cn/console/api-keys and set KIMI_REGION to china"
);
sec(
  "SARVAM_API_KEY",
  "Sarvam",
  "Sarvam AI API subscription key for Token Factory chat, Bulbul text-to-speech, and Saaras speech-to-text in Indian languages. Get yours at https://dashboard.sarvam.ai/"
);
sec(
  "MINIMAX_API_KEY",
  "MiniMax",
  "MiniMax API key for accessing MiniMax AI models. Get yours at https://platform.minimax.chat/user-center/basic-information/interface-key"
);
sec(
  "AKI_API_KEY",
  "AKI",
  "AKI.IO API key for accessing the AKI AI Model Hub. Get yours at https://aki.io/"
);
sec(
  "GEMINI_API_KEY",
  "Gemini",
  "Gemini API key for accessing Google's Gemini AI models. Get yours at https://aistudio.google.com/app/apikey"
);
sec(
  "GOOGLE_CLOUD_PROJECT",
  "Gemini (Google Cloud)",
  "Google Cloud project ID that Gemini on Vertex AI bills to. The project needs billing and the Vertex AI API enabled."
);
sec(
  "GOOGLE_CLOUD_LOCATION",
  "Gemini (Google Cloud)",
  "Vertex AI location, e.g. global, us, eu or us-central1. Defaults to global, the only location that serves preview models."
);
sec(
  "GOOGLE_VERTEX_CREDENTIALS",
  "Gemini (Google Cloud)",
  "Service account key (the whole JSON file) for Gemini on Vertex AI. Leave empty on a local install to use `gcloud auth application-default login`."
);
sec(
  "GOOGLE_VERTEX_API_KEY",
  "Gemini (Google Cloud)",
  "Vertex AI API key (express mode, or a Google Cloud API key bound to a service account), used instead of a service account key."
);
sec(
  "GOOGLE_MAIL_USER",
  "Google Mail",
  "Gmail address the lib.mail nodes (Gmail Search, Add Label, Move To Archive) sign in with."
);
sec(
  "GOOGLE_APP_PASSWORD",
  "Google Mail",
  "Google app password for the lib.mail nodes. Needs 2-step verification on the account. Create one at https://myaccount.google.com/apppasswords"
);
sec(
  "HF_TOKEN",
  "HF",
  "Token for HuggingFace Inference Providers. Get yours at https://huggingface.co/settings/tokens"
);
sec(
  "COHERE_API_KEY",
  "Cohere",
  "Cohere API key for Embed v4 text embeddings and reranking. Get yours at https://dashboard.cohere.com/api-keys"
);
sec(
  "JINA_API_KEY",
  "Jina",
  "Jina AI API key for Jina embedding and reranker models. Get yours at https://jina.ai/api-dashboard/"
);
sec(
  "VOYAGE_API_KEY",
  "Voyage",
  "Voyage AI API key for text and multimodal embeddings. Get yours at https://dashboard.voyageai.com/organization/api-keys"
);
sec(
  "ASSETFEED_API_KEY",
  "AssetFeed",
  "AssetFeed API key for text embeddings. Get yours at https://assetfeed.com/api-keys"
);
sec(
  "LLAMA_API_KEY",
  "LlamaCpp",
  "API key for authenticating with llama-server"
);
sec(
  "REPLICATE_API_TOKEN",
  "Replicate",
  "Replicate API Token for running models on Replicate's cloud infrastructure. Get yours at https://replicate.com/account/api-tokens"
);
sec(
  "ELEVENLABS_API_KEY",
  "ElevenLabs",
  "ElevenLabs API key for high-quality text-to-speech services. Get yours at https://elevenlabs.io/app/settings/api-keys"
);
sec(
  "DEEPGRAM_API_KEY",
  "Deepgram",
  "Deepgram API key for Nova speech-to-text and Aura text-to-speech. Get yours at https://console.deepgram.com/"
);
sec(
  "ASSEMBLYAI_API_KEY",
  "AssemblyAI",
  "AssemblyAI API key for speech-to-text and text-to-speech. Get yours at https://www.assemblyai.com/dashboard/api-keys"
);
sec(
  "FAL_API_KEY",
  "FAL",
  "FAL API key for accessing FAL.ai's serverless AI infrastructure. Get yours at https://fal.ai/dashboard/keys"
);
sec(
  "SERPAPI_API_KEY",
  "Search",
  "SerpAPI API key. Powers web search and the SerpAPI engine capability — Google and its verticals (news, images, scholar, maps, jobs, flights, trends), Bing, DuckDuckGo, YouTube, Amazon, eBay, Walmart, Yelp, and the rest of its catalog. Get yours at https://serpapi.com/manage-api-key"
);
sec(
  "APIFY_API_TOKEN",
  "Search",
  "Apify API token. Powers the Apify actor capability (crawling, browser automation, structured extraction, maps, social, media, screenshots, transcripts) and Apify-backed web search. Get yours at https://console.apify.com/account/integrations"
);
// The name this install shipped first. Still read as a fallback everywhere the
// token is resolved, so an existing configuration keeps working; new setups
// should use APIFY_API_TOKEN, which is what Apify's own docs call it.
sec(
  "APIFY_API_KEY",
  "Search",
  "Deprecated alias for APIFY_API_TOKEN. Existing installs keep working; set APIFY_API_TOKEN for new ones."
);
sec(
  "BRAVE_API_KEY",
  "Search",
  "Brave Search API key for web search. Get yours at https://api-dashboard.search.brave.com/"
);
sec(
  "OPENVERSE_CLIENT_ID",
  "Openverse",
  "Optional Openverse API client id. Openverse search in the asset browser works without it. With it, searches get a higher rate limit. Register an application as described under \"Register and Authenticate\" at https://api.openverse.org/v1/"
);
sec(
  "OPENVERSE_CLIENT_SECRET",
  "Openverse",
  "Openverse API client secret, paired with OPENVERSE_CLIENT_ID."
);
sec("BROWSER_URL", "Browser", "Browser URL for accessing a browser instance");
sec(
  "RUNPOD_API_KEY",
  "RunPod",
  "RunPod API key for accessing serverless endpoints. Get yours at https://www.runpod.io/console/user/settings"
);
sec(
  "VAST_API_KEY",
  "Vast.ai",
  "Vast.ai API key for renting marketplace GPUs to run NodeTool workers. Get yours at https://cloud.vast.ai/manage-keys/"
);
sec(
  "VERDA_CLIENT_ID",
  "Verda",
  "Verda cloud API client id for renting GPU instances to run NodeTool workers. Create credentials at https://cloud.verda.com/ (distinct from the inference key)."
);
sec(
  "VERDA_CLIENT_SECRET",
  "Verda",
  "Verda cloud API client secret, paired with VERDA_CLIENT_ID. Credentials are tied to the team member who created them and are deleted when that member is removed."
);
sec(
  "NODE_SUPABASE_KEY",
  "NodeSupabase",
  "Supabase service key for user-provided nodes"
);
sec(
  "DATA_FOR_SEO_LOGIN",
  "Search",
  "DataForSEO login for web search. Sign up at https://app.dataforseo.com/register"
);
sec(
  "DATA_FOR_SEO_PASSWORD",
  "Search",
  "DataForSEO password for web search. Sign up at https://app.dataforseo.com/register"
);
sec(
  "TRACELOOP_API_KEY",
  "Observability",
  "Traceloop API key for OpenLLMetry trace export. Get yours at https://app.traceloop.com/"
);
sec("KIE_API_KEY", "KIE", "KIE API key for accessing kie.ai. Get yours at https://kie.ai/");
s(
  "KIE_TIMEOUT_SECONDS",
  "KIE",
  "Global timeout in seconds for Kie.ai API calls (0 = use default per-model timeout)"
);
sec(
  "COMFY_API_KEY",
  "Comfy Cloud",
  "Comfy Cloud API key for running ComfyUI workflows on cloud.comfy.org. Get yours at https://platform.comfy.org"
);
sec(
  "TOPAZ_API_KEY",
  "Topaz",
  "Topaz Labs API key for image and video enhancement. Get yours at https://developer.topazlabs.com/"
);
sec(
  "REVE_API_KEY",
  "Reve",
  "Reve API key for image creation, editing, and remix. Get yours at https://api.reve.com/"
);
sec(
  "IMAGINE_API_KEY",
  "ImagineArt",
  "ImagineArt API key for image and video generation. Get yours at https://platform.imagine.art"
);
sec(
  "ATLASCLOUD_API_KEY",
  "AtlasCloud",
  "AtlasCloud.ai API key for chat models (DeepSeek, Qwen, GPT, Claude, Gemini) plus hosted image (GPT Image, Nano Banana, Seedream) and video (Seedance, Veo, Kling, Wan) generation. Get yours at https://www.atlascloud.ai/"
);
sec(
  "HIGGSFIELD_API_KEY_ID",
  "Higgsfield",
  "Higgsfield API key ID. Get credentials at https://platform.higgsfield.ai/"
);
sec(
  "HIGGSFIELD_API_KEY_SECRET",
  "Higgsfield",
  "Higgsfield API key secret. Get credentials at https://platform.higgsfield.ai/"
);
sec(
  "KREA_API_KEY",
  "Krea",
  "Krea API key for image, video, 3D, and audio generation. Optional when signed in with Krea OAuth. Get yours at https://www.krea.ai/settings/api-tokens"
);
sec("USEAPI_API_TOKEN", "useapi.net", "API token for Google Flow and Dreamina through useapi.net. Get yours at https://useapi.net/");
s("USEAPI_GOOGLE_FLOW_EMAIL", "useapi.net", "Google Flow account email for reference image uploads");
s("USEAPI_DREAMINA_ACCOUNT", "useapi.net", "Dreamina account ID (region:email) for reference image uploads");
sec("VGENV_API_KEY", "vgenv", "vgenv API key for MiniMax H3 video generation. Get yours at https://vgenv.com/api-keys");
sec("KLING_API_KEY", "Kling AI", "Kling AI API key for Kling video and image generation. See https://kling.ai/document-api/api/get-started/authentication");
sec("BFL_API_KEY", "Black Forest Labs", "Black Forest Labs API key for FLUX image and video generation. Get yours at https://dashboard.bfl.ai/");
sec("GIKY_API_KEY", "Giky", "Giky API key for Seedance 2.5 first/last-frame video, billed to your prepaid Giky balance. Get yours at https://gikyapi.com/");
sec("LOOPLING_API_KEY", "loopling", "loopling API key for text-to-video and image-to-video, billed to your loopling account. Get yours at https://loopling.ai/developers/keys");
sec("PIXELDOJO_API_KEY", "PixelDojo", "PixelDojo API key for P-Image and P-Video image and video generation, billed to your PixelDojo credits. Get yours at https://pixeldojo.ai/api-platform/api-keys");
sec("TOAPIS_API_KEY", "ToAPIs", "ToAPIs API key for GPT Image and Seedance 2 generation. Get yours at https://toapis.com/");
sec("STUDIOROUTER_API_KEY", "Studio Router", "Studio Router API key for image and video generation. Get yours at https://studiorouter.com/");
sec("MESHY_API_KEY", "Meshy", "Meshy AI API key for 3D model generation. Get yours at https://app.meshy.ai/settings/api-keys");
sec("RODIN_API_KEY", "Rodin", "Rodin AI API key for 3D model generation. Get yours at https://hyperhuman.deemos.com/");
sec(
  "GITHUB_CLIENT_ID",
  "GitHub",
  "GitHub OAuth App Client ID for OAuth PKCE authentication flow. Manage at https://github.com/settings/developers"
);
sec(
  "GITHUB_CLIENT_SECRET",
  "GitHub",
  "GitHub OAuth App Client Secret for OAuth PKCE authentication flow. Manage at https://github.com/settings/developers"
);
sec(
  "SERVER_AUTH_TOKEN",
  "Deployment",
  "Bearer auth token for securing NodeTool server endpoints in deployment. If unset, bearer auth is disabled."
);

markHostPath("executable", [
  "BLENDER_PATH",
  "SD_CPP_SERVER_PATH",
  "ACESTEP_SERVER_PATH",
  "CLAUDE_CLI_PATH",
  "DREAMINA_CLI_PATH"
]);
markHostPath("path", [
  "FONT_PATH",
  "MODEL_FOLDERS",
  "PROJECTS_DIR",
  "VECTORSTORE_DB_PATH",
  "USERS_FILE",
  "TRANSFORMERS_JS_CACHE_DIR",
  "NODE_LLAMA_CPP_MODELS_DIR",
  "WHISPER_CPP_MODELS_DIR",
  "ACESTEP_MODELS_DIR"
]);
