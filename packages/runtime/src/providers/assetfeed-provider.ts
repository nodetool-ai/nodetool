/**
 * AssetFeed Provider — exposes the AssetFeed `/models/embeddings` API through
 * the standard {@link BaseProvider} interface. The wire format mirrors OpenAI's
 * embedding request and response shape.
 *
 * API docs: https://assetfeed.com/models/embeddings/api
 */

import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { createLogger } from "@nodetool-ai/config";
import type { EmbeddingModel, Message, ProviderStreamItem } from "./types.js";
import {
  normalizeEmbeddingTexts,
  postEmbeddingRequest,
  sortEmbeddingsByIndex
} from "./embedding-http.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not asserted.
const log = createLogger("nodetool.runtime.providers.assetfeed");

const ASSETFEED_API_BASE_URL = "https://api.assetfeed.com/api/v1/models";

/** The API accepts at most 64 inputs per request. */
export const ASSETFEED_MAX_BATCH_SIZE = 64;

const ASSETFEED_EMBEDDING_MODELS: EmbeddingModel[] = [
  {
    id: "assetfeed/assetfeed-embed-v1",
    name: "AssetFeed Embed v1",
    provider: "assetfeed",
    dimensions: 1024
  }
];

interface AssetFeedProviderOptions {
  fetchFn?: typeof fetch;
  /**
   * AssetFeed `input_type` hint. Use `"document"` when embedding content for a
   * vector store and `"query"` for retrieval queries against an index.
   * Defaults to `"document"`.
   */
  inputType?: "document" | "query" | null;
}

export class AssetFeedProvider extends BaseProvider {
  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["generate_embedding"];
  }

  static override requiredSecrets(): string[] {
    return ["ASSETFEED_API_KEY"];
  }

  private readonly apiKey: string;
  private readonly _fetch: typeof fetch;
  private readonly inputType: string | null;

  constructor(
    secrets: { ASSETFEED_API_KEY?: string } = {},
    options: AssetFeedProviderOptions = {}
  ) {
    super("assetfeed");
    this.apiKey = secrets.ASSETFEED_API_KEY ?? "";
    this._fetch = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.inputType = options.inputType ?? "document";
    // Stryker disable next-line ConditionalExpression,BlockStatement,BooleanLiteral,StringLiteral: diagnostic warn; missing-key is enforced at call time.
    if (!this.apiKey) {
      // Stryker disable next-line StringLiteral
      log.warn("AssetFeed API key not configured");
    }
  }

  override getContainerEnv() {
    return { ASSETFEED_API_KEY: this.apiKey };
  }

  async generateMessage(
    _args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    throw new Error("assetfeed provider does not support chat generation");
  }

  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    yield* [];
    throw new Error("assetfeed provider does not support chat generation");
  }

  override async getAvailableEmbeddingModels(): Promise<EmbeddingModel[]> {
    return ASSETFEED_EMBEDDING_MODELS;
  }

  override async generateEmbedding(args: {
    text: string | string[];
    model: string;
    dimensions?: number;
  }): Promise<number[][]> {
    if (!this.apiKey) {
      throw new Error("ASSETFEED_API_KEY is not configured");
    }
    const texts = normalizeEmbeddingTexts(args.text);
    const model = args.model || ASSETFEED_EMBEDDING_MODELS[0]!.id;

    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += ASSETFEED_MAX_BATCH_SIZE) {
      const batch = texts.slice(i, i + ASSETFEED_MAX_BATCH_SIZE);
      const body: Record<string, unknown> = { model, input: batch };
      if (this.inputType) {
        body.input_type = this.inputType;
      }
      if (args.dimensions) {
        body.dimensions = args.dimensions;
      }
      const data = await postEmbeddingRequest<{
        data?: Array<{ embedding: number[]; index?: number }>;
      }>({
        fetchFn: this._fetch,
        url: `${ASSETFEED_API_BASE_URL}/embeddings`,
        apiKey: this.apiKey,
        body,
        label: "AssetFeed"
      });
      const rows = data.data ?? [];
      if (rows.length !== batch.length) {
        throw new Error(
          `AssetFeed embedding response has ${rows.length} vectors for ${batch.length} inputs`
        );
      }
      vectors.push(...sortEmbeddingsByIndex(rows));
    }
    return vectors;
  }
}
