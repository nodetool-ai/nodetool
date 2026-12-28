import { createLogger } from "@nodetool-ai/config";
import { isPositiveFiniteNumber, isString } from "@nodetool-ai/protocol";
import { type OpenAICompatProviderOptions } from "./openai-compat-provider.js";
import { DiscoveredCompatProvider } from "./discovered-compat-provider.js";
import type { LanguageModel } from "./types.js";
import { classifyListedModel } from "./custom-model-kinds.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not asserted.
const log = createLogger("nodetool.runtime.providers.aigrow");

const AIGROW_BASE_URL = "https://aigrow.gg/v1";

function rowSupportsTools(row: Record<string, unknown>): boolean {
  if (!Array.isArray(row.supported_parameters)) return true;
  return row.supported_parameters.includes("tools");
}

/**
 * AIGROW is an OpenAI-compatible API serving Claude, GPT, Gemini and other
 * models on one key. Its `/models` listing rows carry `name`,
 * `architecture.output_modalities`, `context_length` and
 * `supported_parameters`.
 */
export class AigrowProvider extends DiscoveredCompatProvider {
  static override requiredSecrets(): string[] {
    return ["AIGROW_API_KEY"];
  }

  constructor(
    secrets: { AIGROW_API_KEY?: string },
    options: OpenAICompatProviderOptions = {}
  ) {
    const apiKey = secrets.AIGROW_API_KEY;
    if (!apiKey) throw new Error("AIGROW_API_KEY is required");
    super(
      {
        providerId: "aigrow",
        apiKey,
        baseURL: AIGROW_BASE_URL
      },
      options
    );
  }

  override getContainerEnv(): Record<string, string> {
    return { AIGROW_API_KEY: this.apiKey };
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
      log.warn("AIGROW model discovery failed", {
        error: error instanceof Error ? error.message : String(error)
      });
      return [];
    }
  }
}
