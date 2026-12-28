import { createLogger } from "@nodetool-ai/config";
import { isPositiveFiniteNumber, isString } from "@nodetool-ai/protocol";
import { type OpenAICompatProviderOptions } from "./openai-compat-provider.js";
import { DiscoveredCompatProvider } from "./discovered-compat-provider.js";
import type { LanguageModel } from "./types.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not asserted.
const log = createLogger("nodetool.runtime.providers.haryai");

const HARYAI_BASE_URL = "https://api.haryai.com/v1";

/**
 * HaryAI is a third-party gateway serving DeepSeek, Claude, GPT, Kimi and
 * MiniMax chat models through an OpenAI-compatible API. Its `/models` listing
 * also carries image, video and audio models. Rows have `display_name`,
 * `model_type` and `contextTokens`.
 */
export class HaryAIProvider extends DiscoveredCompatProvider {
  static override requiredSecrets(): string[] {
    return ["HARYAI_API_KEY"];
  }

  constructor(
    secrets: { HARYAI_API_KEY?: string },
    options: OpenAICompatProviderOptions = {}
  ) {
    const apiKey = secrets.HARYAI_API_KEY;
    if (!apiKey) throw new Error("HARYAI_API_KEY is required");
    super(
      {
        providerId: "haryai",
        apiKey,
        baseURL: HARYAI_BASE_URL
      },
      options
    );
  }

  override getContainerEnv(): Record<string, string> {
    return { HARYAI_API_KEY: this.apiKey };
  }

  /**
   * Keep the rows marked as text models, all of which take tools.
   * Duplicate ids are dropped. Any fetch failure answers `[]`.
   */
  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    try {
      const rows = await this.fetchCompatModelRows();
      const seen = new Set<string>();
      const models: LanguageModel[] = [];
      for (const row of rows) {
        if (row.model_type !== "text") continue;
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        this.toolSupport.set(row.id, true);
        if (isPositiveFiniteNumber(row.contextTokens)) {
          this.contextWindows.set(row.id, row.contextTokens);
        }
        models.push({
          id: row.id,
          name:
            isString(row.display_name) && row.display_name !== ""
              ? row.display_name
              : row.id,
          provider: this.provider
        });
      }
      return models;
    } catch (error) {
      log.warn("HaryAI model discovery failed", {
        error: error instanceof Error ? error.message : String(error)
      });
      return [];
    }
  }
}
