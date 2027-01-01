import { createLogger } from "@nodetool-ai/config";
import { isPositiveFiniteNumber } from "@nodetool-ai/protocol";
import {
  type CompatModelRow,
  type OpenAICompatProviderOptions
} from "./openai-compat-provider.js";
import { DiscoveredCompatProvider } from "./discovered-compat-provider.js";
import type { LanguageModel } from "./types.js";
import { classifyListedModel } from "./custom-model-kinds.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not asserted.
const log = createLogger("nodetool.runtime.providers.quicksilverpro");

const QUICKSILVERPRO_BASE_URL = "https://api.quicksilverpro.io/v1";

/**
 * Speech-to-text and decision rows report text output, so the row's own
 * `supported_apis` decides. A row without the field goes through the shared
 * classifier.
 */
function isChatRow(row: CompatModelRow): boolean {
  return Array.isArray(row.supported_apis)
    ? row.supported_apis.includes("chat.completions")
    : classifyListedModel(row).kind === "language";
}

/**
 * QuickSilver Pro is an OpenAI-compatible API serving open-weight and
 * commercial models on one key. Its `/models` rows carry `supported_apis` and
 * `context_length`. Every chat model takes tools, and the listing has no field
 * for it.
 */
export class QuickSilverProProvider extends DiscoveredCompatProvider {
  static override requiredSecrets(): string[] {
    return ["QUICKSILVERPRO_API_KEY"];
  }

  constructor(
    secrets: { QUICKSILVERPRO_API_KEY?: string },
    options: OpenAICompatProviderOptions = {}
  ) {
    const apiKey = secrets.QUICKSILVERPRO_API_KEY;
    if (!apiKey) throw new Error("QUICKSILVERPRO_API_KEY is required");
    super(
      {
        providerId: "quicksilverpro",
        apiKey,
        baseURL: QUICKSILVERPRO_BASE_URL
      },
      options
    );
  }

  override getContainerEnv(): Record<string, string> {
    return { QUICKSILVERPRO_API_KEY: this.apiKey };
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
        this.toolSupport.set(row.id, true);
        if (isPositiveFiniteNumber(row.context_length)) {
          this.contextWindows.set(row.id, row.context_length);
        }
        models.push({ id: row.id, name: row.id, provider: this.provider });
      }
      return models;
    } catch (error) {
      log.warn("QuickSilver Pro model discovery failed", {
        error: error instanceof Error ? error.message : String(error)
      });
      return [];
    }
  }
}
