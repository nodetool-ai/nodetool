import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import { aceServerPath, runtimeLocations, sdServerPath } from "@nodetool-ai/config";
import { z } from "zod";

/**
 * Credential requirements of the remote providers the runtime registers
 * (`packages/runtime/src/providers/index.ts`). The lean CLI does not load the
 * runtime, so it reads credential state from this table instead.
 */
interface ProviderCredential {
  readonly id: string;
  readonly name: string;
  /** Every listed name must resolve when `credentialGroups` is unset. */
  readonly credentials: readonly string[];
  /**
   * Alternative credential groups (OR of ANDs), in precedence order. When set,
   * the provider is usable as soon as any group has every key resolvable.
   */
  readonly credentialGroups?: readonly (readonly string[])[];
}

export const KEYED_PROVIDERS: readonly ProviderCredential[] = [
  { id: "openai", name: "OpenAI", credentials: ["OPENAI_API_KEY"] },
  { id: "codex", name: "OpenAI Codex (ChatGPT login)", credentials: ["CODEX_ACCESS_TOKEN"] },
  { id: "anthropic", name: "Anthropic", credentials: ["ANTHROPIC_API_KEY"] },
  { id: "gemini", name: "Google Gemini", credentials: ["GEMINI_API_KEY"] },
  { id: "groq", name: "Groq", credentials: ["GROQ_API_KEY"] },
  { id: "mistral", name: "Mistral", credentials: ["MISTRAL_API_KEY"] },
  { id: "moonshot", name: "Moonshot", credentials: ["KIMI_API_KEY"] },
  { id: "sarvam", name: "Sarvam AI", credentials: ["SARVAM_API_KEY"] },
  { id: "minimax", name: "MiniMax", credentials: ["MINIMAX_API_KEY"] },
  { id: "zai", name: "Z.ai", credentials: ["ZAI_API_KEY"] },
  { id: "replicate", name: "Replicate", credentials: ["REPLICATE_API_TOKEN"] },
  { id: "fal_ai", name: "fal", credentials: ["FAL_API_KEY"] },
  { id: "kie", name: "Kie", credentials: ["KIE_API_KEY"] },
  { id: "comfy_cloud", name: "Comfy Cloud", credentials: ["COMFY_API_KEY"] },
  { id: "elevenlabs", name: "ElevenLabs", credentials: ["ELEVENLABS_API_KEY"] },
  { id: "deepgram", name: "Deepgram", credentials: ["DEEPGRAM_API_KEY"] },
  { id: "assemblyai", name: "AssemblyAI", credentials: ["ASSEMBLYAI_API_KEY"] },
  { id: "topaz", name: "Topaz Labs", credentials: ["TOPAZ_API_KEY"] },
  { id: "reve", name: "Reve", credentials: ["REVE_API_KEY"] },
  { id: "imagineart", name: "ImagineArt", credentials: ["IMAGINE_API_KEY"] },
  { id: "atlascloud", name: "AtlasCloud", credentials: ["ATLASCLOUD_API_KEY"] },
  { id: "higgsfield", name: "Higgsfield", credentials: ["HIGGSFIELD_API_KEY_ID", "HIGGSFIELD_API_KEY_SECRET"] },
  { id: "runway", name: "Runway", credentials: ["RUNWAY_ACCESS_TOKEN"] },
  { id: "pika", name: "Pika", credentials: ["PIKA_ACCESS_TOKEN"] },
  { id: "krea", name: "Krea (API key)", credentials: ["KREA_API_KEY"] },
  { id: "krea_account", name: "Krea (your account)", credentials: ["KREA_ACCESS_TOKEN"] },
  { id: "suno", name: "Suno", credentials: ["SUNO_ACCESS_TOKEN"] },
  { id: "useapi", name: "useapi.net", credentials: ["USEAPI_API_TOKEN"] },
  { id: "vgenv", name: "VGenV", credentials: ["VGENV_API_KEY"] },
  { id: "toapis", name: "ToAPIs", credentials: ["TOAPIS_API_KEY"] },
  { id: "studiorouter", name: "Studio Router", credentials: ["STUDIOROUTER_API_KEY"] },
  { id: "kling", name: "Kling AI", credentials: ["KLING_API_KEY"] },
  { id: "bfl", name: "Black Forest Labs", credentials: ["BFL_API_KEY"] },
  { id: "giky", name: "Giky", credentials: ["GIKY_API_KEY"] },
  { id: "loopling", name: "loopling", credentials: ["LOOPLING_API_KEY"] },
  { id: "pixeldojo", name: "PixelDojo", credentials: ["PIXELDOJO_API_KEY"] },
  { id: "aki", name: "AKI", credentials: ["AKI_API_KEY"] },
  { id: "meshy", name: "Meshy", credentials: ["MESHY_API_KEY"] },
  { id: "rodin", name: "Rodin", credentials: ["RODIN_API_KEY"] },
  { id: "openrouter", name: "OpenRouter", credentials: ["OPENROUTER_API_KEY"] },
  { id: "requesty", name: "Requesty", credentials: ["REQUESTY_API_KEY"] },
  { id: "opper", name: "Opper", credentials: ["OPPER_API_KEY"] },
  { id: "cheaperinference", name: "Cheaper Inference", credentials: ["CHEAPER_INFERENCE_API_KEY"] },
  { id: "api_route", name: "API Route", credentials: ["API_ROUTE_API_KEY"] },
  { id: "runcrate", name: "Runcrate", credentials: ["RUNCRATE_API_KEY"] },
  { id: "standardcompute", name: "Standard Compute", credentials: ["STANDARDCOMPUTE_API_KEY"] },
  { id: "uberllm", name: "MartLLM", credentials: ["UBERLLM_API_KEY"] },
  { id: "morse", name: "Morse", credentials: ["MORSE_API_KEY"] },
  { id: "atlara", name: "Atlara", credentials: ["ATLARA_API_KEY"] },
  { id: "bf16", name: "bf16.ai", credentials: ["BF16_API_KEY"] },
  { id: "kunavo", name: "Kunavo", credentials: ["KUNAVO_API_KEY"] },
  { id: "trustedrouter", name: "TrustedRouter", credentials: ["TRUSTEDROUTER_API_KEY"] },
  { id: "aigrow", name: "AIGROW", credentials: ["AIGROW_API_KEY"] },
  { id: "sidehop", name: "Sidehop", credentials: ["SIDEHOP_API_KEY"] },
  { id: "aiapi_network", name: "AI API (aiapi.network)", credentials: ["AIAPI_NETWORK_API_KEY"] },
  { id: "together", name: "Together", credentials: ["TOGETHER_API_KEY"] },
  { id: "alibaba", name: "Alibaba", credentials: ["DASHSCOPE_API_KEY"] },
  { id: "byteplus", name: "BytePlus", credentials: ["BYTEPLUS_ARK_API_KEY"] },
  { id: "cerebras", name: "Cerebras", credentials: ["CEREBRAS_API_KEY"] },
  { id: "evolink", name: "EvoLink", credentials: ["EVOLINK_API_KEY"] },
  { id: "gmi", name: "GMI Cloud", credentials: ["GMI_API_KEY"] },
  { id: "meta", name: "Meta", credentials: ["META_API_KEY"] },
  { id: "cohere", name: "Cohere", credentials: ["COHERE_API_KEY"] },
  { id: "voyage", name: "Voyage AI", credentials: ["VOYAGE_API_KEY"] },
  { id: "jina", name: "Jina AI", credentials: ["JINA_API_KEY"] },
  { id: "assetfeed", name: "AssetFeed", credentials: ["ASSETFEED_API_KEY"] },
  { id: "deepseek", name: "DeepSeek", credentials: ["DEEPSEEK_API_KEY"] },
  { id: "xai", name: "xAI", credentials: ["XAI_API_KEY"] },
  { id: "azure_openai", name: "Azure OpenAI", credentials: ["AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT"] },
  { id: "bedrock", name: "Amazon Bedrock", credentials: ["BEDROCK_ACCESS_KEY_ID", "BEDROCK_SECRET_ACCESS_KEY"] },
  { id: "huggingface", name: "Hugging Face", credentials: ["HF_TOKEN"] },
  { id: "gemini_vertex", name: "Gemini (Google Cloud)", credentials: ["GOOGLE_CLOUD_PROJECT"] },
  { id: "llama_cpp", name: "llama.cpp server", credentials: ["LLAMA_CPP_URL"] },
  { id: "vllm", name: "vLLM", credentials: ["VLLM_BASE_URL"] }
];

/** Names a vendor's own SDK reads, accepted like the runtime registry does. */
export const CREDENTIAL_ALIASES: ReadonlyMap<string, readonly string[]> = new Map([["FAL_API_KEY", ["FAL_KEY"]]]);

/**
 * OAuth access-token keys backed by rows in `nodetool_oauth_credentials`,
 * mapped to the `provider` column value stored there.
 */
export const OAUTH_CREDENTIAL_PROVIDERS: ReadonlyMap<string, string> = new Map([
  ["CODEX_ACCESS_TOKEN", "openai"],
  ["RUNWAY_ACCESS_TOKEN", "runway"],
  ["PIKA_ACCESS_TOKEN", "pika"],
  ["KREA_ACCESS_TOKEN", "krea"],
  ["SUNO_ACCESS_TOKEN", "suno"]
]);

/** Normalized credential groups (OR of ANDs) for a keyed provider entry. */
export function providerCredentialGroups(
  provider: Pick<ProviderCredential, "credentials" | "credentialGroups">
): readonly (readonly string[])[] {
  if (provider.credentialGroups && provider.credentialGroups.length > 0) {
    return provider.credentialGroups;
  }
  return provider.credentials.length > 0 ? [provider.credentials] : [];
}

/** Providers that an installed pack registers, keyed by pack id. */
const PACK_PROVIDERS: readonly { readonly id: string; readonly name: string; readonly pack: string }[] = [
  { id: "transformers_js", name: "Transformers.js (local)", pack: "transformers-js" },
  { id: "whisper_cpp", name: "whisper.cpp (local)", pack: "whisper-cpp" }
];

export type CredentialSource = "env" | "stored" | "oauth" | "claude CLI" | "codex CLI" | "pack" | "runtime";

export interface ProviderState {
  readonly id: string;
  readonly name: string;
  /** Credential names (never values), or the executable, pack or runtime that enables the provider. */
  readonly requires: string;
  readonly usable: boolean;
  readonly source: CredentialSource | null;
}

export interface ProviderStateInput {
  readonly env: NodeJS.ProcessEnv;
  /** Secret names in the local encrypted store. */
  readonly storedKeys: ReadonlySet<string>;
  /** OAuth provider ids stored in `nodetool_oauth_credentials` for the active user that are valid or refreshable. */
  readonly oauthProviders?: ReadonlySet<string>;
  /** OAuth provider ids whose stored user row is expired with no refresh token (blocks fallback to env/API key). */
  readonly expiredOAuthProviders?: ReadonlySet<string>;
  /** Installed pack ids. */
  readonly installedPacks: ReadonlySet<string>;
}

function isExecutable(file: string): boolean {
  try {
    if (!statSync(file).isFile()) { return false; }
    if (process.platform !== "win32") { accessSync(file, constants.X_OK); }
    return true;
  } catch {
    return false;
  }
}

/** The `claude` executable: CLAUDE_CLI_PATH, then the parent Claude Code session's binary, then PATH, then the native installer location. */
export function findClaudeCli(env: NodeJS.ProcessEnv): string | null {
  const pinned = env.CLAUDE_CLI_PATH?.trim();
  if (pinned) { return isExecutable(pinned) ? pinned : null; }
  const name = process.platform === "win32" ? "claude.exe" : "claude";
  // The binary of the Claude Code session that started this process (mirrors `parentSessionCandidate` in the runtime).
  const parent = env.CLAUDE_CODE_EXECPATH?.trim();
  if (parent && basename(parent).toLowerCase() === name && isExecutable(parent)) { return parent; }
  const directories = (env.PATH ?? "").split(delimiter).filter(Boolean);
  if (env.HOME) { directories.push(join(env.HOME, ".local", "bin"), join(env.HOME, ".claude", "local")); }
  for (const directory of directories) {
    const candidate = join(directory, name);
    if (isExecutable(candidate)) { return candidate; }
  }
  return null;
}

/** A ChatGPT login in the Codex CLI's `auth.json`. An API-key login has no tokens. */
const codexCliLoginSchema = z.object({ tokens: z.object({ access_token: z.string().min(1) }) });

/**
 * Whether the Codex CLI holds a ChatGPT login (`codex login`), which the
 * command line's `codex` provider uses when NodeTool has no Codex credential.
 * Mirrors `codexCliAuthPath` in `@nodetool-ai/cli-providers`.
 */
export function hasCodexCliLogin(env: NodeJS.ProcessEnv): boolean {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim();
  const codexHome = env.CODEX_HOME?.trim() || (home ? join(home, ".codex") : null);
  if (!codexHome) { return false; }
  try {
    return codexCliLoginSchema.safeParse(JSON.parse(readFileSync(join(codexHome, "auth.json"), "utf8"))).success;
  } catch {
    // No login file, or one that is not JSON.
    return false;
  }
}

function credentialSource(name: string, input: ProviderStateInput): CredentialSource | null {
  const oauthProvider = OAUTH_CREDENTIAL_PROVIDERS.get(name);
  if (oauthProvider) {
    if (input.oauthProviders?.has(oauthProvider)) {
      return "oauth";
    }
    if (input.expiredOAuthProviders?.has(oauthProvider)) {
      return null;
    }
    // Runtime resolves OAuth access-token keys from `OAuthCredential` (or env),
    // never from ordinary `nodetool_secrets` rows.
    return [name, ...CREDENTIAL_ALIASES.get(name) ?? []].some(candidate => input.env[candidate]) ? "env" : null;
  }
  if (input.storedKeys.has(name)) { return "stored"; }
  return [name, ...CREDENTIAL_ALIASES.get(name) ?? []].some(candidate => input.env[candidate]) ? "env" : null;
}

function isGroupBlockedByExpiredOAuth(
  group: readonly string[],
  input: ProviderStateInput
): boolean {
  return group.some(name => {
    const oauthProvider = OAUTH_CREDENTIAL_PROVIDERS.get(name);
    return Boolean(oauthProvider && input.expiredOAuthProviders?.has(oauthProvider));
  });
}

/** Check the same binary locations as the runtime provider, without loading it or starting sd-server. */
function hasSdCppRuntime(env: NodeJS.ProcessEnv): boolean {
  const directories = [runtimeLocations(env).sdCpp, runtimeLocations({ ...env, NODETOOL_HOST: "cli" }).sdCpp];
  const executable = process.platform === "win32" ? "sd-server.exe" : "sd-server";
  const candidates = [
    env.SD_CPP_SERVER_PATH?.trim(),
    ...directories.filter((directory): directory is string => directory !== null).map(directory => sdServerPath(directory, process.platform)),
    ...(env.PATH ?? "").split(delimiter).filter(Boolean).map(directory => join(directory, executable))
  ];
  return candidates.some(candidate => candidate !== undefined && isExecutable(candidate));
}

/** Check the same binary locations as the acestep provider, without starting ace-server. */
function hasAceStepRuntime(env: NodeJS.ProcessEnv): boolean {
  if (env.ACESTEP_SERVER_URL?.trim()) { return true; }
  const directories = [runtimeLocations(env).aceStep, runtimeLocations({ ...env, NODETOOL_HOST: "cli" }).aceStep];
  const executable = process.platform === "win32" ? "ace-server.exe" : "ace-server";
  const candidates = [
    env.ACESTEP_SERVER_PATH?.trim(),
    ...directories.filter((directory): directory is string => directory !== null).map(directory => aceServerPath(directory)),
    ...(env.PATH ?? "").split(delimiter).filter(Boolean).map(directory => join(directory, executable))
  ];
  return candidates.some(candidate => candidate !== undefined && isExecutable(candidate));
}

/** Credential state of every known provider, without reading any secret value. */
export function providerStates(input: ProviderStateInput): ProviderState[] {
  const keyed = KEYED_PROVIDERS.map((provider): ProviderState => {
    const groups = providerCredentialGroups(provider);
    const requires = groups.map(group => group.join(" + ")).join(" or ");
    let winningSource: CredentialSource | null = null;
    for (const group of groups) {
      const sources = group.map(name => credentialSource(name, input));
      if (sources.every(source => source !== null)) {
        winningSource = sources.includes("oauth")
          ? "oauth"
          : sources.includes("stored")
            ? "stored"
            : "env";
        break;
      }
      if (isGroupBlockedByExpiredOAuth(group, input)) {
        break;
      }
    }
    const usable = winningSource !== null;
    const state: ProviderState = { id: provider.id, name: provider.name, requires, usable, source: winningSource };
    if (!usable && provider.id === "codex" && hasCodexCliLogin(input.env)) {
      return { ...state, usable: true, source: "codex CLI" };
    }
    return state;
  });
  const claude = findClaudeCli(input.env) !== null;
  const sdCpp = hasSdCppRuntime(input.env);
  const aceStep = hasAceStepRuntime(input.env);
  const local: ProviderState[] = [
    { id: "claude_agent_sdk", name: "Claude (claude CLI login)", requires: "claude CLI", usable: claude, source: claude ? "claude CLI" : null },
    { id: "stable_diffusion_cpp", name: "stable-diffusion.cpp (local images)", requires: "runtime sd-cpp (`nodetool runtime add sd-cpp`) or SD_CPP_SERVER_PATH", usable: sdCpp, source: sdCpp ? "runtime" : null },
    { id: "acestep", name: "ACE-Step (local music)", requires: "runtime acestep (`nodetool runtime add acestep`), ACESTEP_SERVER_PATH or ACESTEP_SERVER_URL", usable: aceStep, source: aceStep ? "runtime" : null },
    ...PACK_PROVIDERS.map(provider => {
      const installed = input.installedPacks.has(provider.pack);
      return { id: provider.id, name: provider.name, requires: `pack ${provider.pack}`, usable: installed, source: installed ? "pack" as const : null };
    })
  ];
  return [...keyed, ...local];
}
