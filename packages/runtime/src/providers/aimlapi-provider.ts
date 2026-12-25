import { createLogger } from "@nodetool-ai/config";
import { isPositiveFiniteNumber, isString } from "@nodetool-ai/protocol";
import { type OpenAICompatProviderOptions } from "./openai-compat-provider.js";
import { DiscoveredCompatProvider } from "./discovered-compat-provider.js";
import type { LanguageModel } from "./types.js";
import { classifyListedModel } from "./custom-model-kinds.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not asserted.
const log = createLogger("nodetool.runtime.providers.aimlapi");

const AIMLAPI_BASE_URL = "https://api.aimlapi.com/v1";

/**
 * The listing row `type` of a model served on `/chat/completions`. The same
 * id can appear again under other types (`openai/responses/submit`,
 * `anthropic/messages`, image or video endpoints), so only these rows are
 * offered as chat models.
 */
const CHAT_COMPLETIONS_TYPE = "openai/chat-completions";

function rowInfo(row: Record<string, unknown>): Record<string, unknown> {
  const info = row.info;
  return info !== null && typeof info === "object"
    ? (info as Record<string, unknown>)
    : {};
}

function rowCapabilities(row: Record<string, unknown>): string[] | null {
  return Array.isArray(row.capabilities)
    ? row.capabilities.filter(isString)
    : null;
}

function rowOutputsText(row: Record<string, unknown>): boolean {
  const modalities = row.modalities;
  if (modalities === null || typeof modalities !== "object") return true;
  const output = (modalities as Record<string, unknown>).output;
  return !Array.isArray(output) || output.includes("text");
}

/**
 * AI/ML API is an OpenAI-compatible gateway to chat, reasoning and media
 * models from many vendors. Its `/models?include=all` listing rows carry a
 * `type` (the endpoint the row is served on), `info.name`,
 * `info.contextLength`, `modalities` and `capabilities` (`tools`, `vision`,
 * `streaming`, ...).
 */
export class AimlapiProvider extends DiscoveredCompatProvider {
  static override requiredSecrets(): string[] {
    return ["AIMLAPI_API_KEY"];
  }

  constructor(
    secrets: { AIMLAPI_API_KEY?: string },
    options: OpenAICompatProviderOptions = {}
  ) {
    const apiKey = secrets.AIMLAPI_API_KEY;
    if (!apiKey) throw new Error("AIMLAPI_API_KEY is required");
    super(
      {
        providerId: "aimlapi",
        apiKey,
        baseURL: AIMLAPI_BASE_URL
      },
      options
    );
  }

  override getContainerEnv(): Record<string, string> {
    return { AIMLAPI_API_KEY: this.apiKey };
  }

  /**
   * Keep the `openai/chat-completions` rows that output text and that the
   * shared classifier judges to be language models. Duplicate ids are
   * dropped. Any fetch failure answers `[]`.
   */
  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    try {
      const rows = await this.fetchCompatModelRows(
        `${AIMLAPI_BASE_URL}/models?include=all`
      );
      const seen = new Set<string>();
      const models: LanguageModel[] = [];
      for (const row of rows) {
        if (row.type !== CHAT_COMPLETIONS_TYPE) continue;
        if (!rowOutputsText(row)) continue;
        if (classifyListedModel(row).kind !== "language") continue;
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        const info = rowInfo(row);
        const capabilities = rowCapabilities(row);
        this.toolSupport.set(
          row.id,
          capabilities === null ? true : capabilities.includes("tools")
        );
        if (isPositiveFiniteNumber(info.contextLength)) {
          this.contextWindows.set(row.id, info.contextLength);
        }
        models.push({
          id: row.id,
          name: isString(info.name) && info.name !== "" ? info.name : row.id,
          provider: this.provider
        });
      }
      return models;
    } catch (error) {
      log.warn("AI/ML API model discovery failed", {
        error: error instanceof Error ? error.message : String(error)
      });
      return [];
    }
  }
}
