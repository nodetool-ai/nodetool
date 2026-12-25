/**
 * SERP provider abstraction layer.
 *
 * Port of src/nodetool/agents/serp_providers/serp_providers.py
 *
 * Provides a common interface for search engine results page (SERP) providers
 * so that tool implementations can be provider-agnostic.
 */

import {
  isCloudProfileEnv,
  isServerEnvOnlySetting,
  registerUserCredentialKey
} from "@nodetool-ai/config";
import { readCredentialEnv } from "@nodetool-ai/runtime";

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  position: number;
}

export interface SearchOptions {
  numResults?: number;
  location?: string;
  language?: string;
  engine?: string;
}

/**
 * One image search hit, in the shape `web_search`'s `search_type: "images"`
 * already returns: `link` is the page the image sits on, `original` the image
 * file itself, `thumbnail` a small preview. Kept identical to the SerpAPI and
 * DataForSEO image paths in `capabilities/web.ts` so a caller — the chat
 * result renderer most of all — reads one shape whichever backend answered.
 */
export interface ImageSearchResult {
  title: string | null;
  link: string | null;
  original: string | null;
  thumbnail: string | null;
  position: number;
}

/** What kind of search a backend is being asked for. */
export type SerpSearchType = "web" | "news" | "images";

/**
 * Abstract SERP provider interface.
 *
 * Implementations wrap a specific search API (SerpAPI, DataForSEO, etc.)
 * and normalise results into a common shape.
 */
export interface SerpProvider {
  /** Perform a web search and return normalised results. */
  search(query: string, options?: SearchOptions): Promise<SearchResult[]>;

  /** Perform a web search and return the raw API response. */
  searchRaw(query: string, options?: SearchOptions): Promise<unknown>;

  /**
   * Image search, on the providers whose API offers one. Absent here means
   * the service has no image endpoint we call — routing skips the provider
   * for `search_type: "images"` rather than answering with pages.
   */
  searchImages?(
    query: string,
    options?: SearchOptions
  ): Promise<ImageSearchResult[]>;
}

export type SerpProviderType =
  | "serpapi"
  | "dataforseo"
  | "brave"
  | "apify"
  | "aimlapi"
  | "openai"
  | "gemini"
  | "antigravity"
  | "codex"
  | "claude";

interface SecretResolver {
  getSecret?: (key: string) => Promise<string | null>;
}

async function getSecret(
  key: string,
  resolver?: SecretResolver
): Promise<string | null> {
  return (
    (resolver?.getSecret?.(key) ?? null) ||
    readCredentialEnv(key) ||
    null
  );
}

/**
 * The Claude Code CLI to run. On a shared server it is the operator's
 * executable, so only the environment names it.
 */
async function claudeCliPath(
  resolver?: SecretResolver
): Promise<string | null> {
  if (isServerEnvOnlySetting("CLAUDE_CLI_PATH")) {
    return process.env["CLAUDE_CLI_PATH"] || null;
  }
  return getSecret("CLAUDE_CLI_PATH", resolver);
}

/**
 * Whether a search backend that runs a CLI on the host (`antigravity`,
 * `claude`) is offered. Not on the cloud profile, where the host's CLIs and
 * their sign-ins belong to the operator.
 */
export function hostCliSearchAvailable(
  env: Record<string, string | undefined> = process.env
): boolean {
  return !isCloudProfileEnv(env);
}

/**
 * The secrets each provider needs, for the "is this usable?" check and for the
 * error message when it is not.
 *
 * Declared next to the factory that reads them so the two cannot drift: a
 * provider added to the switch below without an entry here would be invisible
 * to routing, which fails as a silently-skipped backend rather than an error.
 */
export const SERP_PROVIDER_SECRETS: Readonly<
  Record<SerpProviderType, readonly string[]>
> = {
  serpapi: ["SERPAPI_API_KEY"],
  dataforseo: ["DATA_FOR_SEO_LOGIN", "DATA_FOR_SEO_PASSWORD"],
  brave: ["BRAVE_API_KEY"],
  apify: ["APIFY_API_TOKEN", "APIFY_API_KEY"],
  aimlapi: ["AIMLAPI_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  gemini: ["GEMINI_API_KEY"],
  // Antigravity signs in through the `agy` CLI's own credential cache, so it
  // needs no secret. `serpProviderConfigured` checks that the CLI starts.
  antigravity: [],
  // Codex runs on the user's ChatGPT sign-in. The host resolves (and
  // refreshes) the OAuth bearer under this name; it is never an API key.
  codex: ["CODEX_ACCESS_TOKEN"],
  // Claude Code signs in through the `claude` CLI's own credential store.
  // `serpProviderConfigured` checks that the CLI can be found.
  claude: []
};

// Search keys are each user's own. Registering them lets the cloud profile
// withhold a copy left in the server's environment (mayUseServerCredential).
for (const names of Object.values(SERP_PROVIDER_SECRETS)) {
  for (const name of names) registerUserCredentialKey(name);
}

/**
 * The search types each provider's client can answer through
 * `createSerpProvider`.
 *
 * Declared here rather than read off the instance because routing has to know
 * before it builds a client (building one needs the key). A provider whose
 * class implements `searchImages` must list `images` here and one that does
 * not must not: `serp-providers-images.test.ts` instantiates every provider
 * and checks the two against each other, so an image backend cannot be added
 * and left invisible to routing.
 */
export const SERP_PROVIDER_SEARCH_TYPES: Readonly<
  Record<SerpProviderType, readonly SerpSearchType[]>
> = {
  serpapi: ["web"],
  dataforseo: ["web"],
  brave: ["web", "images"],
  apify: ["web"],
  aimlapi: ["web"],
  // OpenAI, Gemini, Antigravity, Codex and Claude Code answer in prose and
  // cite the pages they read; the citations are the result list. None has an
  // image or news endpoint, so routing skips them for those types instead of
  // answering with pages.
  openai: ["web"],
  gemini: ["web"],
  antigravity: ["web"],
  codex: ["web"],
  claude: ["web"]
};

/**
 * Whether every secret `type` needs is present.
 *
 * Apify is the one provider with two acceptable names: `APIFY_API_TOKEN` is
 * what Apify's own docs call it and what the rest of NodeTool's Apify layer
 * reads, while `APIFY_API_KEY` is what this install shipped first. Either
 * satisfies it, so upgrading does not silently turn search off.
 *
 * Antigravity and Claude Code have no secret: each is configured when its
 * CLI is there (`agy` starts, `claude` is found).
 */
export async function serpProviderConfigured(
  type: SerpProviderType,
  resolver?: SecretResolver
): Promise<boolean> {
  if (
    (type === "antigravity" || type === "claude") &&
    !hostCliSearchAvailable()
  ) {
    return false;
  }
  if (type === "antigravity") {
    const { antigravitySearchAvailable } = await import(
      "./antigravity-provider.js"
    );
    return antigravitySearchAvailable();
  }
  if (type === "claude") {
    const { claudeSearchAvailable } = await import("./claude-provider.js");
    return claudeSearchAvailable(await claudeCliPath(resolver));
  }
  const names = SERP_PROVIDER_SECRETS[type];
  if (type === "apify") {
    for (const name of names) {
      if (await getSecret(name, resolver)) return true;
    }
    return false;
  }
  for (const name of names) {
    if (!(await getSecret(name, resolver))) return false;
  }
  return true;
}

export async function createSerpProvider(
  providerType: string,
  resolver?: SecretResolver
): Promise<SerpProvider> {
  const type = providerType.toLowerCase();
  if (
    (type === "antigravity" || type === "claude") &&
    !hostCliSearchAvailable()
  ) {
    throw new Error(
      `The ${type} search backend runs a CLI on the server and is not available on this deployment.`
    );
  }

  switch (type) {
    case "serpapi": {
      const key = await getSecret("SERPAPI_API_KEY", resolver);
      if (!key) {
        throw new Error(
          "SERPAPI_API_KEY is required for SerpAPI provider. Set it as an environment variable or via settings."
        );
      }
      return new (await import("./serpapi-provider.js")).SerpApiProvider(key);
    }

    case "dataforseo": {
      const login = await getSecret("DATA_FOR_SEO_LOGIN", resolver);
      const password = await getSecret("DATA_FOR_SEO_PASSWORD", resolver);
      if (!login || !password) {
        throw new Error(
          "DATA_FOR_SEO_LOGIN and DATA_FOR_SEO_PASSWORD are required for DataForSEO provider."
        );
      }
      return new (await import("./dataforseo-provider.js")).DataForSeoProvider(
        login,
        password
      );
    }

    case "brave": {
      const key = await getSecret("BRAVE_API_KEY", resolver);
      if (!key) {
        throw new Error(
          "BRAVE_API_KEY is required for Brave provider. Set it as an environment variable or via settings."
        );
      }
      return new (await import("./brave-provider.js")).BraveProvider(key);
    }

    case "apify": {
      const key =
        (await getSecret("APIFY_API_TOKEN", resolver)) ??
        (await getSecret("APIFY_API_KEY", resolver));
      if (!key) {
        throw new Error(
          "APIFY_API_TOKEN is required for the Apify provider. Set it as an environment variable or via settings."
        );
      }
      return new (await import("./apify-provider.js")).ApifyProvider(key);
    }

    case "aimlapi": {
      const key = await getSecret("AIMLAPI_API_KEY", resolver);
      if (!key) {
        throw new Error(
          "AIMLAPI_API_KEY is required for the AI/ML API search provider. Set it as an environment variable or via settings."
        );
      }
      return new (await import("./aimlapi-provider.js")).AimlapiSearchProvider(
        key
      );
    }

    case "openai": {
      const key = await getSecret("OPENAI_API_KEY", resolver);
      if (!key) {
        throw new Error(
          "OPENAI_API_KEY is required for the OpenAI search provider. Set it as an environment variable or via settings."
        );
      }
      return new (await import("./openai-provider.js")).OpenAiSearchProvider(
        key
      );
    }

    case "gemini": {
      const key = await getSecret("GEMINI_API_KEY", resolver);
      if (!key) {
        throw new Error(
          "GEMINI_API_KEY is required for the Gemini search provider. Set it as an environment variable or via settings."
        );
      }
      return new (await import("./gemini-provider.js")).GeminiSearchProvider(
        key
      );
    }

    case "antigravity":
      // No key: the search runs on the `agy` CLI's signed-in account, and a
      // missing CLI or sign-in fails the search with the CLI's own remedy.
      return new (await import("./antigravity-provider.js"))
        .AntigravitySearchProvider();

    case "codex": {
      const token = await getSecret("CODEX_ACCESS_TOKEN", resolver);
      if (!token) {
        throw new Error(
          "Codex web search needs a ChatGPT sign-in. Sign in to Codex in Settings → Models & Providers."
        );
      }
      return (await import("./codex-provider.js")).CodexSearchProvider.fromToken(
        token
      );
    }

    case "claude":
      // No key: the search runs on the `claude` CLI's signed-in subscription,
      // and a missing CLI fails the search with the CLI's own remedy.
      return new (await import("./claude-provider.js")).ClaudeSearchProvider({
        cliPath: await claudeCliPath(resolver)
      });

    default:
      throw new Error(
        `Unknown SERP provider: ${providerType}. Supported: ${Object.keys(
          SERP_PROVIDER_SECRETS
        ).join(", ")}`
      );
  }
}

export { SerpApiProvider } from "./serpapi-provider.js";
export { DataForSeoProvider } from "./dataforseo-provider.js";
export { BraveProvider } from "./brave-provider.js";
export { ApifyProvider } from "./apify-provider.js";
export { AimlapiSearchProvider } from "./aimlapi-provider.js";
export { OpenAiSearchProvider, OPENAI_SEARCH_MODEL } from "./openai-provider.js";
export { GeminiSearchProvider, GEMINI_SEARCH_MODEL } from "./gemini-provider.js";
export { AntigravitySearchProvider } from "./antigravity-provider.js";
export { CodexSearchProvider } from "./codex-provider.js";
export { ClaudeSearchProvider, CLAUDE_SEARCH_MODEL } from "./claude-provider.js";
export type { ModelSearchAnswer, ModelSearchProvider } from "./model-search.js";
