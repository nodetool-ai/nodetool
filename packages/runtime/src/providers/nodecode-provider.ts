import { createLogger } from "@nodetool-ai/config";
import { isPositiveFiniteNumber, isString } from "@nodetool-ai/protocol";
import { type OpenAICompatProviderOptions } from "./openai-compat-provider.js";
import { DiscoveredCompatProvider } from "./discovered-compat-provider.js";
import type { LanguageModel } from "./types.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not asserted.
const log = createLogger("nodetool.runtime.providers.nodecode");

const NODECODE_BASE_URL = "https://api.nodecode.ai/v1";

/** The listing reports this yes/no classifier as a chat model. */
const CLASSIFIER_ID = "nodecode-decide-v1";

/**
 * Nodecode is an OpenAI-compatible inference API serving Cyber v1, an
 * uncensored DeepSeek V4.1 Flash. Its `/models` rows carry `name`, `kind` and
 * `context_length`. The `kind` field separates chat models from the image
 * model.
 */
export class NodecodeProvider extends DiscoveredCompatProvider {
  static override requiredSecrets(): string[] {
    return ["NODECODE_API_KEY"];
  }

  constructor(
    secrets: { NODECODE_API_KEY?: string },
    options: OpenAICompatProviderOptions = {}
  ) {
    const apiKey = secrets.NODECODE_API_KEY;
    if (!apiKey) throw new Error("NODECODE_API_KEY is required");
    super(
      {
        providerId: "nodecode",
        apiKey,
        baseURL: NODECODE_BASE_URL
      },
      options
    );
  }

  override getContainerEnv(): Record<string, string> {
    return { NODECODE_API_KEY: this.apiKey };
  }

  /**
   * Keep the chat models, all of which take tools. Duplicate ids are dropped.
   * Any fetch failure answers `[]`.
   */
  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    try {
      const rows = await this.fetchCompatModelRows();
      const seen = new Set<string>();
      const models: LanguageModel[] = [];
      for (const row of rows) {
        if (row.kind !== "chat" || row.id === CLASSIFIER_ID) continue;
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        this.toolSupport.set(row.id, true);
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
      log.warn("Nodecode model discovery failed", {
        error: error instanceof Error ? error.message : String(error)
      });
      return [];
    }
  }
}
