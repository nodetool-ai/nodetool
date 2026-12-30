import { createLogger } from "@nodetool-ai/config";
import {
  isNonEmptyString,
  isPositiveFiniteNumber
} from "@nodetool-ai/protocol";
import { type OpenAICompatProviderOptions } from "./openai-compat-provider.js";
import { DiscoveredCompatProvider } from "./discovered-compat-provider.js";
import type { LanguageModel } from "./types.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not asserted.
const log = createLogger("nodetool.runtime.providers.aiapi_network");

const AIAPI_NETWORK_BASE_URL = "https://api.aiapi.network/v1";

function rowSupportsTools(row: Record<string, unknown>): boolean {
  return Array.isArray(row.features) ? row.features.includes("tools") : true;
}

/**
 * AI API (aiapi.network) is an OpenAI-compatible API for models from several
 * labs. Its `/models` listing also carries image, video, audio and embedding
 * models, and each row names its kind in `type`.
 */
export class AIAPINetworkProvider extends DiscoveredCompatProvider {
  static override requiredSecrets(): string[] {
    return ["AIAPI_NETWORK_API_KEY"];
  }

  constructor(
    secrets: { AIAPI_NETWORK_API_KEY?: string },
    options: OpenAICompatProviderOptions = {}
  ) {
    const apiKey = secrets.AIAPI_NETWORK_API_KEY;
    if (!apiKey) throw new Error("AIAPI_NETWORK_API_KEY is required");
    super(
      {
        providerId: "aiapi_network",
        apiKey,
        baseURL: AIAPI_NETWORK_BASE_URL
      },
      options
    );
  }

  override getContainerEnv(): Record<string, string> {
    return { AIAPI_NETWORK_API_KEY: this.apiKey };
  }

  /**
   * Keep the rows whose `type` is `text`. Duplicate ids are dropped. Any fetch
   * failure answers `[]`.
   */
  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    try {
      const rows = await this.fetchCompatModelRows();
      const seen = new Set<string>();
      const models: LanguageModel[] = [];
      for (const row of rows) {
        if (row.type !== "text") continue;
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        this.toolSupport.set(row.id, rowSupportsTools(row));
        if (isPositiveFiniteNumber(row.context_length)) {
          this.contextWindows.set(row.id, row.context_length);
        }
        models.push({
          id: row.id,
          name: isNonEmptyString(row.name) ? row.name : row.id,
          provider: this.provider
        });
      }
      return models;
    } catch (error) {
      log.warn("AI API (aiapi.network) model discovery failed", {
        error: error instanceof Error ? error.message : String(error)
      });
      return [];
    }
  }
}
