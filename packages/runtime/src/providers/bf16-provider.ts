import { createLogger } from "@nodetool-ai/config";
import { isPositiveFiniteNumber, isString } from "@nodetool-ai/protocol";
import { type OpenAICompatProviderOptions } from "./openai-compat-provider.js";
import { DiscoveredCompatProvider } from "./discovered-compat-provider.js";
import type { LanguageModel } from "./types.js";
import { classifyListedModel } from "./custom-model-kinds.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not asserted.
const log = createLogger("nodetool.runtime.providers.bf16");

const BF16_BASE_URL = "https://api.bf16.ai/v1";

function rowContextWindow(row: Record<string, unknown>): number | null {
  if (isPositiveFiniteNumber(row.context_length)) return row.context_length;
  if (isPositiveFiniteNumber(row.context_window)) return row.context_window;
  return null;
}

function rowSupportsTools(row: Record<string, unknown>): boolean {
  if (typeof row.supports_tools === "boolean") return row.supports_tools;
  if (Array.isArray(row.supported_parameters)) {
    return row.supported_parameters.includes("tools");
  }
  return true;
}

/**
 * bf16.ai is an OpenAI-compatible inference API serving uncensored open-weight
 * models and smart router aliases (`bf16/auto*`). Its `/models` listing rows
 * carry `name`, `output_modalities`, `context_length` / `context_window`,
 * `supports_tools` and `supported_parameters`.
 */
export class BF16Provider extends DiscoveredCompatProvider {
  static override requiredSecrets(): string[] {
    return ["BF16_API_KEY"];
  }

  constructor(
    secrets: { BF16_API_KEY?: string },
    options: OpenAICompatProviderOptions = {}
  ) {
    const apiKey = secrets.BF16_API_KEY;
    if (!apiKey) throw new Error("BF16_API_KEY is required");
    super(
      {
        providerId: "bf16",
        apiKey,
        baseURL: BF16_BASE_URL
      },
      options
    );
  }

  override getContainerEnv(): Record<string, string> {
    return { BF16_API_KEY: this.apiKey };
  }

  /**
   * Keep the chat models the shared classifier judges to be language models.
   * Duplicate ids are dropped. Any fetch failure answers `[]`.
   */
  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    try {
      const rows = await this.fetchCompatModelRows();
      const seen = new Set<string>();
      const models: LanguageModel[] = [];
      for (const row of rows) {
        if (classifyListedModel(row).kind !== "language") continue;
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        this.toolSupport.set(row.id, rowSupportsTools(row));
        const contextWindow = rowContextWindow(row);
        if (contextWindow !== null) {
          this.contextWindows.set(row.id, contextWindow);
        }
        models.push({
          id: row.id,
          name: isString(row.name) && row.name !== "" ? row.name : row.id,
          provider: this.provider
        });
      }
      return models;
    } catch (error) {
      log.warn("bf16.ai model discovery failed", {
        error: error instanceof Error ? error.message : String(error)
      });
      return [];
    }
  }
}
