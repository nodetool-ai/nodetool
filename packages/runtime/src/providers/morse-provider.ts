import { createLogger } from "@nodetool-ai/config";
import {
  isPositiveFiniteNumber,
  isRecord,
  isString
} from "@nodetool-ai/protocol";
import { type OpenAICompatProviderOptions } from "./openai-compat-provider.js";
import { DiscoveredCompatProvider } from "./discovered-compat-provider.js";
import type { LanguageModel } from "./types.js";
import { classifyListedModel } from "./custom-model-kinds.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not asserted.
const log = createLogger("nodetool.runtime.providers.morse");

const MORSE_BASE_URL = "https://inference.trymorse.ai/v1";

/** The context window a Morse row reports: the largest `tiers[].context_tokens`. */
function tierContextTokens(tiers: unknown): number | null {
  if (!Array.isArray(tiers)) return null;
  let best: number | null = null;
  for (const tier of tiers) {
    if (!isRecord(tier) || !isPositiveFiniteNumber(tier.context_tokens))
      continue;
    if (best === null || tier.context_tokens > best) best = tier.context_tokens;
  }
  return best;
}

/**
 * Morse is a private, OpenAI-compatible inference API whose catalog includes
 * uncensored open-weight models next to standard ones. Its public `/models`
 * listing rows carry `label`, `supported_parameters` and per-tier
 * `context_tokens`.
 */
export class MorseProvider extends DiscoveredCompatProvider {
  static override requiredSecrets(): string[] {
    return ["MORSE_API_KEY"];
  }

  constructor(
    secrets: { MORSE_API_KEY?: string },
    options: OpenAICompatProviderOptions = {}
  ) {
    const apiKey = secrets.MORSE_API_KEY;
    if (!apiKey) throw new Error("MORSE_API_KEY is required");
    super(
      {
        providerId: "morse",
        apiKey,
        baseURL: MORSE_BASE_URL
      },
      options
    );
  }

  override getContainerEnv(): Record<string, string> {
    return { MORSE_API_KEY: this.apiKey };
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
        const params = row.supported_parameters;
        this.toolSupport.set(
          row.id,
          Array.isArray(params) ? params.includes("tools") : true
        );
        const contextWindow = tierContextTokens(row.tiers);
        if (contextWindow !== null) {
          this.contextWindows.set(row.id, contextWindow);
        }
        models.push({
          id: row.id,
          name: isString(row.label) && row.label !== "" ? row.label : row.id,
          provider: this.provider
        });
      }
      return models;
    } catch (error) {
      log.warn("Morse model discovery failed", {
        error: error instanceof Error ? error.message : String(error)
      });
      return [];
    }
  }
}
