import { createLogger } from "@nodetool-ai/config";
import { isPositiveFiniteNumber, isString } from "@nodetool-ai/protocol";
import { type OpenAICompatProviderOptions } from "./openai-compat-provider.js";
import { DiscoveredCompatProvider } from "./discovered-compat-provider.js";
import type { LanguageModel } from "./types.js";
import { classifyListedModel } from "./custom-model-kinds.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not asserted.
const log = createLogger("nodetool.runtime.providers.sidehop");

const SIDEHOP_BASE_URL = "https://api.sidehop.com/v1";
const CHAT_ENDPOINT = "/v1/chat/completions";

/** A row without an `endpoint` counts as chat. */
function isChatRow(row: Record<string, unknown>): boolean {
  return !isString(row.endpoint) || row.endpoint === CHAT_ENDPOINT;
}

function rowSupportsTools(row: Record<string, unknown>): boolean {
  return Array.isArray(row.supported_parameters)
    ? row.supported_parameters.includes("tools")
    : true;
}

/**
 * Sidehop is an OpenAI-compatible inference API serving open and uncensored
 * models. Its `/models` listing rows carry `endpoint`, `context_length` and
 * `supported_parameters`. The `endpoint` field separates chat models from the
 * decisions model, which chat completions does not serve.
 */
export class SidehopProvider extends DiscoveredCompatProvider {
  static override requiredSecrets(): string[] {
    return ["SIDEHOP_API_KEY"];
  }

  constructor(
    secrets: { SIDEHOP_API_KEY?: string },
    options: OpenAICompatProviderOptions = {}
  ) {
    const apiKey = secrets.SIDEHOP_API_KEY;
    if (!apiKey) throw new Error("SIDEHOP_API_KEY is required");
    super(
      {
        providerId: "sidehop",
        apiKey,
        baseURL: SIDEHOP_BASE_URL
      },
      options
    );
  }

  override getContainerEnv(): Record<string, string> {
    return { SIDEHOP_API_KEY: this.apiKey };
  }

  /**
   * Keep the rows served on chat completions that the shared classifier judges
   * to be language models. Duplicate ids are dropped. Any fetch failure
   * answers `[]`.
   */
  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    try {
      const rows = await this.fetchCompatModelRows();
      const seen = new Set<string>();
      const models: LanguageModel[] = [];
      for (const row of rows) {
        if (!isChatRow(row)) continue;
        if (classifyListedModel(row).kind !== "language") continue;
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        this.toolSupport.set(row.id, rowSupportsTools(row));
        if (isPositiveFiniteNumber(row.context_length)) {
          this.contextWindows.set(row.id, row.context_length);
        }
        models.push({ id: row.id, name: row.id, provider: this.provider });
      }
      return models;
    } catch (error) {
      log.warn("Sidehop model discovery failed", {
        error: error instanceof Error ? error.message : String(error)
      });
      return [];
    }
  }
}
