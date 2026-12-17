import { createLogger } from "@nodetool-ai/config";
import { isString } from "@nodetool-ai/protocol";
import { type OpenAICompatProviderOptions } from "./openai-compat-provider.js";
import { DiscoveredCompatProvider } from "./discovered-compat-provider.js";
import type { LanguageModel } from "./types.js";
import { classifyListedModel } from "./custom-model-kinds.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not asserted.
const log = createLogger("nodetool.runtime.providers.atlara");

const ATLARA_BASE_URL = "https://api.atlara.ai/v1";

/**
 * Embedding and speech-to-text ids share the `/models` listing with chat
 * models and carry no type metadata, so they are dropped by name.
 */
const NON_CHAT_ID_PATTERN = /embedding|whisper|transcribe/i;

/**
 * Atlara is a local-first, OpenAI-compatible API serving open models plus
 * Claude, GPT and Gemini on one key. Its `/models` listing rows carry `id`
 * and `display_name` only, so tools stay on and no context window is known.
 */
export class AtlaraProvider extends DiscoveredCompatProvider {
  static override requiredSecrets(): string[] {
    return ["ATLARA_API_KEY"];
  }

  constructor(
    secrets: { ATLARA_API_KEY?: string },
    options: OpenAICompatProviderOptions = {}
  ) {
    const apiKey = secrets.ATLARA_API_KEY;
    if (!apiKey) throw new Error("ATLARA_API_KEY is required");
    super(
      {
        providerId: "atlara",
        apiKey,
        baseURL: ATLARA_BASE_URL
      },
      options
    );
  }

  override getContainerEnv(): Record<string, string> {
    return { ATLARA_API_KEY: this.apiKey };
  }

  /**
   * Keep the chat models the shared classifier judges to be language models,
   * minus embedding and speech-to-text ids. Duplicate ids are dropped. Any
   * fetch failure answers `[]`.
   */
  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    try {
      const rows = await this.fetchCompatModelRows();
      const seen = new Set<string>();
      const models: LanguageModel[] = [];
      for (const row of rows) {
        if (classifyListedModel(row).kind !== "language") continue;
        if (NON_CHAT_ID_PATTERN.test(row.id)) continue;
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        this.toolSupport.set(row.id, true);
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
      log.warn("Atlara model discovery failed", {
        error: error instanceof Error ? error.message : String(error)
      });
      return [];
    }
  }
}
