import { createLogger } from "@nodetool-ai/config";
import {
  isNonEmptyString,
  isPositiveFiniteNumber,
  isRecord
} from "@nodetool-ai/protocol";
import { DiscoveredCompatProvider } from "./discovered-compat-provider.js";
import type { OpenAICompatProviderOptions } from "./openai-compat-provider.js";
import type { LanguageModel } from "./types.js";

const log = createLogger("nodetool.runtime.providers.kunavo");

/** Kunavo lists chat and media models together and declares a route for each. */
export class KunavoProvider extends DiscoveredCompatProvider {
  static override requiredSecrets(): string[] {
    return ["KUNAVO_API_KEY"];
  }

  constructor(
    secrets: { KUNAVO_API_KEY?: string },
    options: OpenAICompatProviderOptions = {}
  ) {
    const apiKey = secrets.KUNAVO_API_KEY;
    if (!apiKey) throw new Error("KUNAVO_API_KEY is required");
    super(
      { providerId: "kunavo", apiKey, baseURL: "https://api.kunavo.com/v1" },
      options
    );
  }

  override getContainerEnv(): Record<string, string> {
    return { KUNAVO_API_KEY: this.apiKey };
  }

  /** Use the route and capability flags from the same authenticated listing. */
  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    const rows = await this.fetchCompatModelRows().catch(() => {
      log.warn("Kunavo model discovery failed");
      return [];
    });
    const models: LanguageModel[] = [];
    this.toolSupport.clear();
    this.contextWindows.clear();
    for (const row of rows) {
      const meta = row.kunavo;
      if (!isRecord(meta) || meta.endpoint !== "chat") continue;
      if (this.toolSupport.has(row.id)) continue;
      const { capabilities } = meta;
      this.toolSupport.set(
        row.id,
        Array.isArray(capabilities) && capabilities.includes("function")
      );
      const limit = isPositiveFiniteNumber(row.context_length)
        ? row.context_length
        : meta.context_window;
      if (isPositiveFiniteNumber(limit)) this.contextWindows.set(row.id, limit);
      models.push({
        id: row.id,
        name: isNonEmptyString(row.name) ? row.name : row.id,
        provider: this.provider
      });
    }
    return models;
  }
}
