/**
 * Provider factory for the chat CLI.
 *
 * Construction and credential wiring are delegated to the runtime provider
 * registry (`@nodetool-ai/runtime`), so every provider registered there is
 * reachable from the CLI without a hand-maintained switch. The curated lists
 * below (`KNOWN_PROVIDERS`, `DEFAULT_MODELS`) only drive the interactive
 * autocomplete and default-model hints for the common chat providers.
 */

import type {
  BaseProvider,
  CodexProvider,
  GetSecret,
  Message,
  ProviderStreamItem,
  ProviderTool,
  ToolCall as ProviderToolCall
} from "@nodetool-ai/runtime";
import {
  BaseProvider as BaseProviderClass,
  createPythonBridge,
  FakeProvider,
  getProvider,
  getProviderSecretKey,
  isProviderConfigured,
  listRegisteredProviderIds,
  PythonProvider,
  registerProvider,
  syncCustomProviders,
  unregisterProvider,
  RECOMMENDED_MODELS
} from "@nodetool-ai/runtime";
import { initializeInstalledExecutionHost } from "@nodetool-ai/pack-manager";
import { readCachedHfModels } from "@nodetool-ai/huggingface";
import {
  CUSTOM_PROVIDERS_SETTING_KEY,
  parseCustomProviderCatalog,
  type ToolCall,
  type UnifiedModel
} from "@nodetool-ai/protocol";
import { getSecret, Setting } from "@nodetool-ai/models";
import { resolveCodexCliAccessToken } from "./codex-cli-login.js";

export { codexCliAuthPath, resolveCodexCliAccessToken } from "./codex-cli-login.js";
export {
  CLAUDE_CODE_SESSION_PROVIDER,
  isClaudeCodeSession,
  sessionDefaultProvider
} from "./claude-code-session.js";
export type InferenceEvent =
  | { readonly type: "chunk"; readonly content: string }
  | { readonly type: "tool_call"; readonly id: string; readonly name: string; readonly args: ToolCall["args"] }
  | { readonly type: "error"; readonly message: string }
  | { readonly type: "done" };

export interface InferenceClient {
  readonly inference: (messages: Message[], model: string, provider: string, tools?: ProviderTool[]) => AsyncGenerator<InferenceEvent>;
}
import { importPack, MissingPackError } from "@nodetool-ai/node-catalog";

async function registerPackProvider(pack: "transformers-js" | "whisper-cpp"): Promise<void> {
  if (pack === "transformers-js") {
    const module = await importPack<{ readonly registerTransformersJsProvider: () => void }>(pack, "@nodetool-ai/transformers-js-provider");
    module.registerTransformersJsProvider();
  } else {
    const module = await importPack<{ readonly registerWhisperCppProviders: () => void }>(pack);
    module.registerWhisperCppProviders();
  }
}

async function registerAvailablePackProviders(): Promise<void> {
  for (const pack of ["transformers-js", "whisper-cpp"] as const) {
    try {
      await registerPackProvider(pack);
    } catch (error) {
      if (!(error instanceof MissingPackError)) { throw error; }
    }
  }
}

/**
 * Chat-capable providers surfaced in interactive autocomplete (`/provider <tab>`)
 * and the `--provider` help text. This is a curated subset of the registry —
 * the well-known LLM chat APIs plus the local servers. Any other registered
 * provider (evolink, vllm, llama_cpp, …) still works when passed explicitly via
 * `--provider <id>`; it just isn't listed here.
 */
export const KNOWN_PROVIDERS = [
  "anthropic",
  "claude_agent_sdk",
  "antigravity",
  "copilot",
  "openai",
  "codex",
  "gemini",
  "xai",
  "groq",
  "mistral",
  "deepseek",
  "moonshot",
  "sarvam",
  "minimax",
  "zai",
  "cerebras",
  "gmi",
  "meta",
  "alibaba",
  "together",
  "openrouter",
  "requesty",
  "opper",
  "cheaperinference",
  "api_route",
  "runcrate",
  "standardcompute",
  "uberllm",
  "morse",
  "atlara",
  "bf16",
  "kunavo",
  "trustedrouter",
  "aigrow",
  "sidehop",
  "quicksilverpro",
  "huggingface",
  "replicate",
  "kie",
  "aki",
  "ollama",
  "lmstudio",
  "mlx",
  "node_llama_cpp"
] as const;
export type KnownProvider = (typeof KNOWN_PROVIDERS)[number];

/**
 * Providers reachable without an API key: the local servers plus the Claude
 * Agent SDK, Antigravity and Copilot (which authenticate with the machine's
 * logged-in `claude`, `agy` or `copilot` CLI instead of a key).
 */
const LOCAL_PROVIDERS: readonly string[] = [
  "whisper_cpp",
  "whisper_cpp_server",
  "lmstudio",
  "ollama",
  "mlx",
  "claude_agent_sdk",
  "antigravity",
  "copilot",
  "node_llama_cpp",
  "stable_diffusion_cpp",
  "acestep",
  "wangp"
];

/**
 * Providers served only through the local Python worker (no TS implementation).
 * They aren't in the runtime registry until the stdio bridge connects and
 * advertises them, so `createProvider` connects the bridge on demand for these.
 */
const PYTHON_ONLY_PROVIDERS: readonly string[] = ["mlx"];

/** MLX (and other Python-local models) only run on Apple Silicon. */
function isAppleSilicon(): boolean {
  return process.platform === "darwin" && process.arch === "arm64";
}

/** Default model shown when switching to a provider in interactive mode. */
export const DEFAULT_MODELS = {
  anthropic: "claude-sonnet-4-6",
  claude_agent_sdk: "sonnet",
  antigravity: "gemini-3.1-pro-high",
  copilot: "auto",
  openai: "gpt-5.4",
  codex: "gpt-5.5",
  gemini: "gemini-2.5-flash",
  xai: "grok-4",
  groq: "llama-3.3-70b-versatile",
  mistral: "mistral-large-latest",
  deepseek: "deepseek-chat",
  moonshot: "kimi-k2.7",
  sarvam: "sarvam-105b",
  minimax: "MiniMax-M2",
  zai: "glm-5.1",
  cerebras: "llama-3.3-70b",
  gmi: "meta-llama/Llama-3.3-70B-Instruct",
  meta: "muse-spark-1.2",
  alibaba: "qwen3-max",
  together: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
  openrouter: "openai/gpt-5.4-mini",
  requesty: "openai/gpt-4o-mini",
  opper: "gpt-5.4-mini",
  cheaperinference: "gpt-5.4-mini",
  api_route: "claude-haiku-4-5",
  runcrate: "deepseek-ai/DeepSeek-V4.1-Flash",
  standardcompute: "StandardCompute",
  uberllm: "deepseek/deepseek-v4.1-flash",
  morse: "z-ai/glm-5.3-flash-uncensored",
  atlara: "DeepSeek-V4.1-Flash",
  bf16: "bf16/auto",
  kunavo: "claude-haiku-4-5",
  trustedrouter: "deepseek/deepseek-v4-flash",
  aigrow: "claude-haiku-5.5",
  sidehop: "glm-5.3",
  quicksilverpro: "deepseek-v4.1-flash-1214",
  huggingface: "meta-llama/Llama-3.3-70B-Instruct",
  replicate: "anthropic/claude-4.5-sonnet",
  kie: "gpt-5-5",
  aki: "llama3_chat",
  ollama: "qwen-3.5:4b",
  lmstudio: "qwen/qwen3.5-9b",
  mlx: "mlx-community/Qwen3.5-0.8B-OptiQ-4bit",
  node_llama_cpp: "qwen2.5-3b-instruct-q4_k_m.gguf"
} as const satisfies Record<KnownProvider, string>;

function isKnownProvider(providerId: string): providerId is KnownProvider {
  return Object.hasOwn(DEFAULT_MODELS, providerId);
}

/** The default model for a provider id, or undefined when the provider has none. */
export function defaultModelFor(providerId: string): string | undefined {
  const id = providerId.toLowerCase();
  return isKnownProvider(id) ? DEFAULT_MODELS[id] : undefined;
}

function hasAccountCatalog(
  provider: BaseProvider
): provider is BaseProvider & Pick<CodexProvider, "listAccountLanguageModels"> {
  return "listAccountLanguageModels" in provider && typeof provider.listAccountLanguageModels === "function";
}

/**
 * The model a run uses when the caller names none. Codex serves a different
 * catalog to each account, so its default is the first model the account's
 * live catalog lists. Throws with guidance when that catalog cannot be loaded.
 */
export async function resolveDefaultModel(
  providerId: string
): Promise<string | undefined> {
  const id = providerId.toLowerCase();
  if (id !== "codex") { return defaultModelFor(id); }
  const provider = await createProviderStrict(id);
  if (!hasAccountCatalog(provider)) { return defaultModelFor(id); }
  try {
    const [first] = await provider.listAccountLanguageModels();
    return first.id;
  } catch (error) {
    throw new Error(
      `Could not load the Codex models for this account (${
        error instanceof Error ? error.message : String(error)
      }). Pass --model <id> with a model your ChatGPT plan offers. ` +
        "The Codex CLI lists them under /model.",
      { cause: error }
    );
  }
}

/**
 * The secret the command line hands every provider: the encrypted DB (user
 * "1"), with the environment fallback handled by the registry. Codex also
 * accepts the Codex CLI login, after a NodeTool sign-in and CODEX_ACCESS_TOKEN.
 */
const resolveForUser1: GetSecret = async (key) => {
  const value = await getSecret(key, "1");
  if (value || key !== "CODEX_ACCESS_TOKEN" || process.env.CODEX_ACCESS_TOKEN) {
    return value;
  }
  return resolveCodexCliAccessToken();
};

/**
 * Lazily spawn the local Python worker bridge and register the Python-only
 * providers it advertises (e.g. `mlx`, local HuggingFace) into the runtime
 * registry. Idempotent: the bridge is connected once per process and the
 * promise cached. On failure the cache is cleared so a later call can retry,
 * and the error is rethrown so the caller can explain why the provider is
 * unavailable.
 */
let pythonProvidersPromise: Promise<void> | null = null;
let pythonBridge: ReturnType<typeof createPythonBridge> | null = null;
let pythonProvidersEpoch = 0;
const registeredPythonProviderIds = new Set<string>();

function unregisterPythonProviders(): void {
  for (const id of registeredPythonProviderIds) {
    unregisterProvider(id);
  }
  registeredPythonProviderIds.clear();
}

async function ensurePythonProvidersRegistered(): Promise<void> {
  if (!pythonProvidersPromise) {
    const epoch = pythonProvidersEpoch;
    pythonProvidersPromise = (async () => {
      await initializeInstalledExecutionHost(import.meta.url);
      if (epoch !== pythonProvidersEpoch) {
        throw new Error("Python providers were closed during startup.");
      }
      const bridge = createPythonBridge();
      pythonBridge = bridge;
      await bridge.connect();
      if (epoch !== pythonProvidersEpoch) {
        throw new Error("Python providers were closed during startup.");
      }
      const infos = await bridge.listProviders();
      if (epoch !== pythonProvidersEpoch) {
        throw new Error("Python providers were closed during startup.");
      }
      for (const info of infos) {
        // Don't shadow a TS-native provider that owns the same id (e.g. the
        // hosted HuggingFace provider vs. the Python local one).
        if (listRegisteredProviderIds().includes(info.id)) continue;
        // SAFETY: PythonProvider's constructor has an overload taking the
        // registry's kwargs object (`_id`, `_bridge`, `_capabilities`), but the
        // overloaded signature does not satisfy the registry's single-argument
        // constructor type.
        registerProvider(info.id, PythonProvider as never, {
          _bridge: bridge,
          _id: info.id,
          _capabilities: info.capabilities
        });
        registeredPythonProviderIds.add(info.id);
      }
    })().catch((err) => {
      if (epoch === pythonProvidersEpoch) {
        pythonProvidersPromise = null;
        pythonBridge?.close();
        pythonBridge = null;
        unregisterPythonProviders();
      }
      throw err;
    });
  }
  return pythonProvidersPromise;
}

/**
 * Stop the Python worker if this process started one. The worker is a child
 * process, so a command that leaves it running never exits.
 */
export function closePythonProviders(): void {
  pythonProvidersEpoch += 1;
  pythonBridge?.close();
  pythonBridge = null;
  pythonProvidersPromise = null;
  unregisterPythonProviders();
}

/**
 * Start the Python worker for a command that lists every provider, so MLX
 * and the other Python providers appear. Without a Python environment the
 * command still lists the rest, with a notice on stderr.
 */
async function tryPythonProviders(): Promise<void> {
  if (PYTHON_ONLY_PROVIDERS.every((id) => listRegisteredProviderIds().includes(id))) {
    return;
  }
  await initializeInstalledExecutionHost(import.meta.url);
  try {
    await ensurePythonProvidersRegistered();
  } catch (err) {
    console.error(
      `Python providers skipped: the Python worker could not start (${
        err instanceof Error ? err.message : String(err)
      }).`
    );
  }
}

/**
 * Register the user's OpenAI-compatible endpoints into the runtime registry.
 * The server does this on every request; the CLI has no request, so every
 * entrance that resolves a provider calls it once. Non-fatal: an unreachable
 * database leaves the built-in providers working.
 */
let customProvidersPromise: Promise<void> | null = null;
export async function ensureCustomProvidersRegistered(): Promise<void> {
  await registerAvailablePackProviders();
  if (!customProvidersPromise) {
    customProvidersPromise = (async () => {
      const setting = await Setting.find("1", CUSTOM_PROVIDERS_SETTING_KEY);
      if (setting) {
        syncCustomProviders(parseCustomProviderCatalog(setting.getValue()));
      }
    })().catch(() => {
      customProvidersPromise = null;
    });
  }
  return customProvidersPromise;
}

/** Build a registered provider, rejecting unknown ids instead of falling back. */
export async function createProviderStrict(
  providerId: string
): Promise<BaseProvider> {
  const id = providerId.toLowerCase();
  if (id === "transformers_js") { await registerPackProvider("transformers-js"); }
  if (id === "whisper_cpp" || id === "whisper_cpp_server") { await registerPackProvider("whisper-cpp"); }
  await ensureCustomProvidersRegistered();
  if (
    PYTHON_ONLY_PROVIDERS.includes(id) &&
    !listRegisteredProviderIds().includes(id)
  ) {
    await initializeInstalledExecutionHost(import.meta.url);
    try {
      await ensurePythonProvidersRegistered();
    } catch (err) {
      throw new Error(
        `Provider "${id}" needs the local Python worker, which could not be started ` +
          `(${err instanceof Error ? err.message : String(err)}). Ensure the nodetool ` +
          `Python environment is installed and activated (e.g. \`conda activate nodetool\`).`
      );
    }
    if (!listRegisteredProviderIds().includes(id)) {
      throw new Error(
        `Provider "${id}" is not available from the Python worker on this machine` +
          (id === "mlx" && !isAppleSilicon() ? " (MLX requires Apple Silicon)." : ".")
      );
    }
  }
  if (!listRegisteredProviderIds().includes(id)) {
    throw new Error(`Unknown provider "${id}"`);
  }
  return getProvider(id, resolveForUser1);
}

/** Build a provider, preserving the chat CLI's Ollama fallback for unknown ids. */
export async function createProvider(
  providerId: string
): Promise<BaseProvider> {
  const id = providerId.toLowerCase();
  if (id === "transformers_js") { await registerPackProvider("transformers-js"); }
  if (id === "whisper_cpp" || id === "whisper_cpp_server") { await registerPackProvider("whisper-cpp"); }
  await ensureCustomProvidersRegistered();
  if (
    !PYTHON_ONLY_PROVIDERS.includes(id) &&
    !listRegisteredProviderIds().includes(id)
  ) {
    return getProvider("ollama", resolveForUser1);
  }
  return createProviderStrict(id);
}

/**
 * The secret/env key a provider needs (e.g. `"OPENROUTER_API_KEY"`), or null
 * for local/keyless providers. Used to tell the user which key to set when a
 * provider can't be constructed.
 */
export function providerSecretKey(providerId: string): string | null {
  return getProviderSecretKey(providerId.toLowerCase());
}

/**
 * Build a map of `{providerId -> BaseProvider}` for use by the agent's
 * `find_model` tool and media tool dispatch. Includes every registered
 * provider whose required credentials resolve (local providers have none, so
 * they're always present). Construction failures are skipped silently.
 */
export async function buildConfiguredProviders(
  options: { includePython?: boolean } = {}
): Promise<Record<string, BaseProvider>> {
  const result: Record<string, BaseProvider> = {};
  await ensureCustomProvidersRegistered();
  if (options.includePython) {
    await tryPythonProviders();
  }
  for (const id of listRegisteredProviderIds()) {
    try {
      if (await isProviderConfigured(id, resolveForUser1)) {
        result[id] = await getProvider(id, resolveForUser1);
      }
    } catch {
      // Provider failed to construct (bad/missing config) — skip it.
    }
  }
  return result;
}

export type ProviderModelKind =
  | "llm"
  | "image"
  | "tts"
  | "asr"
  | "video"
  | "embedding";

export async function listConfiguredProviderInfo(): Promise<
  Array<{ provider: string; capabilities: string[] }>
> {
  const providers = await buildConfiguredProviders({ includePython: true });
  return Object.entries(providers).map(([provider, instance]) => ({
    provider,
    capabilities: instance.getCapabilities()
  }));
}

export interface ConfiguredLanguageModel {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
}

export interface ConfiguredLanguageModelCatalog {
  readonly providers: readonly string[];
  readonly models: readonly ConfiguredLanguageModel[];
}

/**
 * Language models exposed by every configured provider. A provider whose
 * catalog is temporarily unavailable remains selectable by an explicit
 * `provider/model` spec, while the other providers still populate the picker.
 */
export async function listConfiguredLanguageModels(): Promise<
  ConfiguredLanguageModelCatalog
> {
  const providers = await buildConfiguredProviders();
  const models = await Promise.all(
    Object.entries(providers).map(async ([provider, instance]) => {
      try {
        return (await instance.getAvailableLanguageModels()).map((model) => ({
          id: model.id,
          name: model.name,
          provider
        }));
      } catch {
        return [];
      }
    })
  );
  return {
    providers: Object.keys(providers),
    models: models.flat()
  };
}

function toUnifiedModel(
  model: {
    id: string;
    name: string;
    provider: string;
    voices?: string[];
    supportedTasks?: string[];
    durations?: number[];
    resolutions?: string[];
    aspectRatios?: string[];
  },
  type: string
): UnifiedModel {
  return {
    id: model.id,
    type,
    name: model.name,
    provider: model.provider,
    repo_id: null,
    path: null,
    downloaded:
      model.provider === "ollama" ||
      model.provider === "llama_cpp" ||
      model.provider === "node_llama_cpp" ||
      model.provider === "whisper_cpp" ||
      model.provider === "whisper_cpp_server",
    tags: [model.provider],
    voices: model.voices ?? null,
    supported_tasks: model.supportedTasks ?? null,
    durations: model.durations ?? null,
    resolutions: model.resolutions ?? null,
    aspect_ratios: model.aspectRatios ?? null
  };
}

export async function listProviderModels(
  providerId: string,
  kind: ProviderModelKind
): Promise<UnifiedModel[]> {
  const id = providerId.toLowerCase();
  // Explicit discovery may show test models without admitting them to automatic selection.
  const provider = id === "fake" && kind === "llm"
    ? new FakeProvider()
    : await createProviderStrict(id);
  if (kind === "llm") {
    const models = await provider.getAvailableLanguageModels();
    const toolSupport = await Promise.all(
      models.map((model) => provider.hasToolSupport(model.id).catch(() => null))
    );
    return models.map((model, index) => ({
      ...toUnifiedModel(model, "language_model"),
      supports_tools: toolSupport[index]
    }));
  }

  switch (kind) {
    case "image":
      return (await provider.getAvailableImageModels()).map((model) =>
        toUnifiedModel(model, "image_model")
      );
    case "tts":
      return (await provider.getAvailableTTSModels()).map((model) =>
        toUnifiedModel(model, "tts_model")
      );
    case "asr":
      return (await provider.getAvailableASRModels()).map((model) =>
        toUnifiedModel(model, "asr_model")
      );
    case "video":
      return (await provider.getAvailableVideoModels()).map((model) =>
        toUnifiedModel(model, "video_model")
      );
    case "embedding":
      return (await provider.getAvailableEmbeddingModels()).map((model) =>
        toUnifiedModel(model, "embedding_model")
      );
  }
}

/**
 * The full model catalog assembled locally, mirroring the server's
 * `models.all` endpoint without a running server: the recommended models, the
 * language models of every configured provider (tagged with tool support), and
 * the locally cached HuggingFace repos. Provider and cache failures are skipped
 * so one broken provider never sinks the whole list.
 */
export async function listAllModels(): Promise<UnifiedModel[]> {
  const all: UnifiedModel[] = [...RECOMMENDED_MODELS];

  const providers = await buildConfiguredProviders({ includePython: true });
  const perProvider = await Promise.all(
    Object.values(providers).map(async (instance) => {
      try {
        const models = await instance.getAvailableLanguageModels();
        const toolFlags = await Promise.all(
          models.map((model) =>
            instance.hasToolSupport(model.id).catch(() => null)
          )
        );
        return models.map((model, index) => ({
          ...toUnifiedModel(model, "language_model"),
          supports_tools: toolFlags[index]
        }));
      } catch {
        // Provider unavailable — skip it.
        return [];
      }
    })
  );
  for (const models of perProvider) all.push(...models);

  try {
    all.push(...(await readCachedHfModels()));
  } catch {
    // HuggingFace cache unavailable — continue without it.
  }

  return all;
}

/** Ollama's locally installed language models, read straight from the daemon. */
export async function listOllamaModels(): Promise<UnifiedModel[]> {
  return listProviderModels("ollama", "llm");
}

/**
 * The set of chat providers currently usable: local/keyless providers plus any
 * hosted provider whose key resolves from the encrypted DB or env. Async
 * because it consults the secret store; the interactive picker uses this to
 * disable providers that can't be selected. Mirrors `availableProviders()` but
 * also picks up DB-stored keys (not just env).
 */
export async function configuredProviderIds(): Promise<Set<string>> {
  await registerAvailablePackProviders();
  const flags = await Promise.all(
    KNOWN_PROVIDERS.map((id) => {
      // mlx is keyless but registered lazily (via the Python bridge), so
      // isProviderConfigured() reports false until the bridge connects. Treat
      // it as selectable on the only platform that can run it.
      if (id === "mlx") return Promise.resolve(isAppleSilicon());
      return isProviderConfigured(id, resolveForUser1);
    })
  );
  return new Set(KNOWN_PROVIDERS.filter((_, i) => flags[i]));
}

/**
 * Which chat providers have credentials configured (env-only — a fast sync
 * check used by autocomplete). Local providers are always listed, with
 * `ollama` kept last for stable display ordering.
 */
export function availableProviders(): string[] {
  const available: string[] = [];
  for (const id of KNOWN_PROVIDERS) {
    if (LOCAL_PROVIDERS.includes(id)) continue;
    const key = getProviderSecretKey(id);
    if (key && process.env[key]) available.push(id);
  }
  if (isAppleSilicon()) available.push("mlx");
  // Keyless: surfaced like the local servers (the `claude` CLI carries its own
  // subscription auth).
  available.push("claude_agent_sdk");
  available.push("lmstudio");
  available.push("ollama");
  return available;
}

/**
 * A provider that routes all inference through the NodeTool WebSocket server.
 * Used in agent mode when --url is passed: the server handles LLM calls,
 * so no local API keys are required.
 */
export class WebSocketProvider extends BaseProviderClass {
  constructor(
    private readonly client: InferenceClient,
    private readonly defaultModel: string,
    private readonly providerId: string
  ) {
    // ProviderId = "openai" | "anthropic" | ... | string, which collapses to string
    super(providerId);
  }

  async generateMessage(args: {
    messages: Message[];
    model: string;
    tools?: ProviderTool[];
    maxTokens?: number;
  }): Promise<Message> {
    let content = "";
    const toolCalls: ProviderToolCall[] = [];
    for await (const item of this.generateMessages(args)) {
      if ("type" in item && item.type === "chunk") {
        content += item.content ?? "";
      } else if (!("type" in item)) {
        toolCalls.push(item);
      }
    }
    return toolCalls.length > 0
      ? { role: "assistant", content, toolCalls }
      : { role: "assistant", content };
  }

  async *generateMessages(args: {
    messages: Message[];
    model: string;
    tools?: ProviderTool[];
  }): AsyncGenerator<ProviderStreamItem> {
    const model = args.model || this.defaultModel;
    for await (const event of this.client.inference(
      args.messages,
      model,
      this.providerId,
      args.tools
    )) {
      if (event.type === "chunk") {
        yield { type: "chunk", content: event.content };
      } else if (event.type === "tool_call") {
        yield { id: event.id, name: event.name, args: event.args };
      } else if (event.type === "error") {
        throw new Error(event.message);
      }
    }
  }
}
