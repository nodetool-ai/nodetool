import { createLogger } from "@nodetool-ai/config";
import {
  isPositiveFiniteNumber,
  isRecord,
  isString
} from "@nodetool-ai/protocol";
import {
  type CompatModelRow,
  type OpenAICompatProviderOptions
} from "./openai-compat-provider.js";
import { DiscoveredCompatProvider } from "./discovered-compat-provider.js";
import type { LanguageModel } from "./types.js";
import { classifyListedModel } from "./custom-model-kinds.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not asserted.
const log = createLogger("nodetool.runtime.providers.trustedrouter");

const TRUSTEDROUTER_BASE_URL = "https://api.trustedrouter.com/v1";

/** Attribution headers sent with every TrustedRouter request. */
const TRUSTEDROUTER_HEADERS: Record<string, string> = {
  "HTTP-Referer": "https://nodetool.ai",
  "X-Title": "NodeTool"
};

/**
 * Embedding, rerank and transcription rows share the listing with chat models,
 * and some of them report text output, so the row's own `supports_chat` flag
 * decides. A row without the flag goes through the shared classifier.
 */
function isChatRow(row: CompatModelRow): boolean {
  const metadata = row.trustedrouter;
  if (isRecord(metadata) && typeof metadata.supports_chat === "boolean") {
    return metadata.supports_chat;
  }
  return classifyListedModel(row).kind === "language";
}

/**
 * TrustedRouter is an OpenAI-compatible router serving open and commercial
 * models on one key. Its `/models` rows carry `name`, `context_length`,
 * `supported_parameters` and a `trustedrouter` block naming the endpoints a
 * model answers on.
 */
export class TrustedRouterProvider extends DiscoveredCompatProvider {
  static override requiredSecrets(): string[] {
    return ["TRUSTEDROUTER_API_KEY"];
  }

  constructor(
    secrets: { TRUSTEDROUTER_API_KEY?: string },
    options: OpenAICompatProviderOptions = {}
  ) {
    const apiKey = secrets.TRUSTEDROUTER_API_KEY;
    if (!apiKey) throw new Error("TRUSTEDROUTER_API_KEY is required");
    super(
      {
        providerId: "trustedrouter",
        apiKey,
        baseURL: TRUSTEDROUTER_BASE_URL,
        defaultHeaders: TRUSTEDROUTER_HEADERS
      },
      options
    );
  }

  override getContainerEnv(): Record<string, string> {
    return { TRUSTEDROUTER_API_KEY: this.apiKey };
  }

  /**
   * Keep the chat models. Duplicate ids are dropped. Any fetch failure
   * answers `[]`.
   */
  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    try {
      const rows = await this.fetchCompatModelRows();
      const seen = new Set<string>();
      const models: LanguageModel[] = [];
      for (const row of rows) {
        if (!isChatRow(row)) continue;
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        const parameters = row.supported_parameters;
        this.toolSupport.set(
          row.id,
          Array.isArray(parameters) ? parameters.includes("tools") : true
        );
        if (isPositiveFiniteNumber(row.context_length)) {
          this.contextWindows.set(row.id, row.context_length);
        }
        models.push({
          id: row.id,
          name: isString(row.name) && row.name !== "" ? row.name : row.id,
          provider: this.provider
        });
      }
      return models;
    } catch (error) {
      log.warn("TrustedRouter model discovery failed", {
        error: error instanceof Error ? error.message : String(error)
      });
      return [];
    }
  }
}
