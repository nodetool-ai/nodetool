/**
 * Base class for providers that speak the OpenAI Chat Completions dialect
 * against a non-OpenAI endpoint (Groq, Cerebras, xAI, Mistral, DeepSeek, …).
 *
 * Chat — the only surface these providers ever used the `openai` npm package
 * for — runs on the internal {@link OpenAICompatClient} over `fetch`. The SDK
 * client inherited from {@link OpenAIProvider} remains as a lazily-created
 * fallback for the OpenAI-compatible media/embedding endpoints some gateways
 * also expose (Together ASR, OpenRouter images, Mistral embeddings); it is
 * never constructed on the chat path.
 */
import OpenAI from "openai";
import {
  isNonEmptyString,
  isRecord,
  type Chunk
} from "@nodetool-ai/protocol/guest";
import { createLogger } from "@nodetool-ai/config";
import { OpenAIProvider } from "./openai-provider.js";
import {
  OpenAICompatClient,
  decodeChatCompletion,
  type ChatCompletionsRequest
} from "./openai-compat/index.js";
import type {
  LanguageModel,
  Message,
  MessageTextContent,
  ProviderId,
  ProviderStreamItem,
  ProviderTool,
  ToolCall,
  ProviderEffort
} from "./types.js";
import type { BaseProvider } from "./base-provider.js";

const log = createLogger("nodetool.runtime.providers.openai-compat");

interface OpenAICompatConfig {
  /** Provider id reported by this instance (e.g. `"groq"`). */
  providerId: ProviderId;
  apiKey: string;
  /** Chat endpoint root, e.g. `https://api.groq.com/openai/v1`. */
  baseURL: string;
  /** Extra headers on every chat request (gateway attribution etc.). */
  defaultHeaders?: Record<string, string>;
}

export interface OpenAICompatProviderOptions {
  /** SDK client used only by inherited non-chat surfaces (images, ASR, …). */
  client?: OpenAI;
  clientFactory?: (apiKey: string) => OpenAI;
  fetchFn?: typeof fetch;
  /** Internal chat client override (tests). */
  compatClient?: OpenAICompatClient;
}

/** One row of a `GET /models` listing: an id plus whatever else the vendor sent. */
export type CompatModelRow = Record<string, unknown> & { id: string };

interface MutableToolCall {
  id: string;
  name: string;
  arguments: string;
}

export class OpenAICompatProvider extends OpenAIProvider {
  private _compatClient: OpenAICompatClient | null;
  private readonly _compatConfig: OpenAICompatConfig;
  private readonly _compatFetch: typeof fetch;

  constructor(
    config: OpenAICompatConfig,
    options: OpenAICompatProviderOptions = {}
  ) {
    super(
      { OPENAI_API_KEY: config.apiKey },
      {
        providerId: config.providerId,
        client: options.client,
        clientFactory:
          options.clientFactory ??
          ((key) => {
            const clientOptions: ConstructorParameters<typeof OpenAI>[0] = {
              apiKey: key,
              baseURL: config.baseURL
            };
            if (config.defaultHeaders) {
              clientOptions.defaultHeaders = config.defaultHeaders;
            }
            return new OpenAI(clientOptions);
          }),
        fetchFn: options.fetchFn
      }
    );
    this._compatConfig = config;
    this._compatClient = options.compatClient ?? null;
    this._compatFetch = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  }

  /** The injected (or global) `fetch`, for surfaces this class does not cover. */
  protected get compatFetch(): typeof fetch {
    return this._compatFetch;
  }

  /** Chat endpoint root this instance was configured with. */
  protected get compatBaseURL(): string {
    return this._compatConfig.baseURL;
  }

  protected override apiBaseUrl(): string {
    return this._compatConfig.baseURL;
  }

  protected override apiDefaultHeaders(): Record<string, string> {
    return this._compatConfig.defaultHeaders ?? {};
  }

  /**
   * Decode an OpenAI-shaped `GET /models` listing into language models tagged
   * with this provider's id.
   *
   * A failed request answers `[]` rather than throwing: model discovery runs
   * on every picker open, across every configured provider, and one bad key
   * must not break the others. The status is logged so a user staring at an
   * empty list can find the 401 in the log.
   */
  protected async listCompatModels(
    url: string = `${this._compatConfig.baseURL}/models`,
    init: { headers?: Record<string, string>; signal?: AbortSignal } = {}
  ): Promise<LanguageModel[]> {
    const rows = await this.fetchCompatModelRows(url, init);
    return rows.map((row) => ({
      id: row.id,
      name: isNonEmptyString(row.name) ? row.name : row.id,
      provider: this.provider
    }));
  }

  /**
   * The raw rows of an OpenAI-shaped `GET /models` listing, keeping every
   * field the endpoint sent so callers can read vendor metadata (a `type`,
   * output modalities) beyond the id. Rows without a string id are dropped;
   * a failed request answers `[]` for the reason given on
   * {@link listCompatModels}.
   */
  protected async fetchCompatModelRows(
    url: string = `${this._compatConfig.baseURL}/models`,
    init: { headers?: Record<string, string>; signal?: AbortSignal } = {}
  ): Promise<CompatModelRow[]> {
    const request: RequestInit = {
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        // Same precedence as OpenAICompatClient: a configured header (gateway
        // attribution, a non-Bearer auth scheme) wins over the default.
        ...this._compatConfig.defaultHeaders,
        ...init.headers
      }
    };
    if (init.signal) {
      request.signal = init.signal;
    }
    const response = await this._compatFetch(url, request);

    if (!response.ok) {
      log.warn("Model listing failed", {
        provider: this.provider,
        url,
        status: response.status
      });
      return [];
    }

    const payload: unknown = await response.json();
    const rows = isRecord(payload) ? payload.data : undefined;
    // Stryker disable next-line ArrayDeclaration: the fallback is filtered downstream (rows need a string id), so [] vs any array is observably identical.
    return (Array.isArray(rows) ? rows : [])
      .filter(isRecord)
      .filter((row): row is CompatModelRow => isNonEmptyString(row.id));
  }

  protected getCompatClient(): OpenAICompatClient {
    if (!this._compatClient) {
      this._compatClient = new OpenAICompatClient({
        baseURL: this._compatConfig.baseURL,
        apiKey: this._compatConfig.apiKey,
        defaultHeaders: this._compatConfig.defaultHeaders,
        fetchFn: this._compatFetch
      });
    }
    return this._compatClient;
  }

  /**
   * `max_completion_tokens` sent when the caller sets no `maxTokens`.
   * Undefined omits the field and leaves the cap to the server.
   */
  protected get defaultMaxTokens(): number | undefined {
    return 16384;
  }

  /**
   * Flatten a system message whose content is an array of parts to its text.
   * The inherited conversion keeps only string content and sent an empty
   * system prompt for the array form.
   */
  override async convertMessage(
    message: Message, model?: string
  ): Promise<Record<string, unknown>> {
    if (message.role === "system" && Array.isArray(message.content)) {
      const text = message.content
        .filter((part): part is MessageTextContent => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      return super.convertMessage({ ...message, content: text });
    }
    const encoded = await super.convertMessage(message, model);
    if (model && this.replaysChatToolReasoning(model) && message.role === "assistant") {
      const reasoning = message.toolCalls?.find(
        (call) => call._chatToolReasoning?.provider === this.provider && call._chatToolReasoning.model === model
      )?._chatToolReasoning;
      if (reasoning) encoded.reasoning_content = reasoning.content;
    }
    return encoded;
  }

  /** Shared request assembly for both streaming and non-streaming chat. */
  private async buildChatRequest(
    args: {
      messages: Message[];
      model: string;
      tools?: ProviderTool[];
      toolChoice?: string | "any";
      maxTokens?: number;
      temperature?: number;
      topP?: number;
      presencePenalty?: number;
      frequencyPenalty?: number;
      audio?: Record<string, unknown>;
      effort?: ProviderEffort;
    },
    stream: boolean
  ): Promise<ChatCompletionsRequest> {
    const {
      model,
      tools = [],
      toolChoice,
      maxTokens = this.defaultMaxTokens,
      temperature,
      topP,
      presencePenalty,
      frequencyPenalty,
      audio
    } = args;

    const messages = this.convertSystemToUserForOModels(args.messages, model);
    const openaiMessages = await Promise.all(
      messages.map((m) => this.convertMessage(m, model))
    );

    const request: ChatCompletionsRequest = {
      model,
      messages: openaiMessages,
      stream
    };
    if (maxTokens != null) request.max_completion_tokens = maxTokens;
    if (stream) request.stream_options = { include_usage: true };

    if (temperature != null) request.temperature = temperature;
    if (topP != null) request.top_p = topP;
    if (presencePenalty != null) request.presence_penalty = presencePenalty;
    if (frequencyPenalty != null) request.frequency_penalty = frequencyPenalty;

    if (audio) {
      request.audio = audio;
      request.modalities = ["text", "audio"];
    }

    if (tools.length > 0 && (await this.hasToolSupport(model))) {
      request.tools = this.formatTools(tools);
      if (toolChoice) {
        request.tool_choice =
          toolChoice === "any"
            ? "required"
            : { type: "function", function: { name: toolChoice } };
      }
    }

    return this.transformChatRequest(request, args.effort);
  }

  /**
   * Last edit of the assembled request before dispatch. Subclasses override
   * this when their endpoint deviates from OpenAI's dialect — e.g. a provider
   * that only accepts `max_tokens` instead of `max_completion_tokens`.
   */
  protected transformChatRequest(
    request: ChatCompletionsRequest,
    _effort?: ProviderEffort
  ): ChatCompletionsRequest {
    return request;
  }

  /** Some Chat dialects require the original reasoning on subsequent tool turns. */
  protected replaysChatToolReasoning(_model: string): boolean {
    return false;
  }

  /**
   * Provider-specific classification for an OpenAI-compatible failure. The
   * request is the final converted wire payload, so subclasses can diagnose
   * vendor limits without rebuilding or logging caller messages.
   */
  protected handleCompatError(
    error: unknown,
    _request: ChatCompletionsRequest
  ): unknown {
    return error;
  }

  override async *generateMessages(
    args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    // A subclass whose endpoint also serves the Responses API routes its
    // models there; the inherited path handles them.
    if (this.usesResponsesApi(args.model)) {
      yield* super.generateMessages(args);
      return;
    }
    const { model } = args;
    const request = await this.buildChatRequest(args, true);

    log.debug("OpenAI-compatible chat request", {
      provider: this.provider,
      model
    });

    this.recordRequestPayload(request);
    const deltaToolCalls = new Map<number, MutableToolCall>();
    const replayReasoning = this.replaysChatToolReasoning(model);
    let toolReasoning = "";

    try {
      const stream = this.getCompatClient().chatCompletionsStream(request, {
        signal: args.signal
      });
      for await (const chunk of stream) {
        if (chunk.usage) {
          this.trackUsage(model, {
            inputTokens: chunk.usage.prompt_tokens ?? 0,
            outputTokens: chunk.usage.completion_tokens ?? 0,
            cachedTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0
          });
        }

        const choice = chunk.choices?.[0];
        if (!choice) continue;

        const delta = choice.delta;

        // llama-server, vLLM and LM Studio move `<think>` text out of
        // `content` into a separate field. Surface it like Ollama's
        // `thinking`, or the UI shows nothing for the whole reasoning phase.
        const reasoning = delta?.reasoning_content ?? delta?.reasoning;
        if (isNonEmptyString(reasoning)) {
          if (replayReasoning) toolReasoning += reasoning;
          const thinkingChunk: Chunk = {
            type: "chunk",
            content: reasoning,
            done: false,
            thinking: true
          };
          yield thinkingChunk;
        }

        if (delta?.audio?.data) {
          const audioChunk: Chunk = {
            type: "chunk",
            content_type: "audio",
            content: String(delta.audio.data)
          };
          yield audioChunk;
        }

        if (Array.isArray(delta?.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const index = Number(tc.index ?? 0);
            const current = deltaToolCalls.get(index) ?? {
              id: String(tc.id ?? ""),
              name: String(tc.function?.name ?? ""),
              arguments: ""
            };

            if (tc.id) current.id = String(tc.id);
            if (tc.function?.name) current.name = String(tc.function.name);
            if (tc.function?.arguments)
              current.arguments += String(tc.function.arguments);

            deltaToolCalls.set(index, current);
          }
        }

        if (delta?.content !== undefined || choice.finish_reason === "stop") {
          const item: Chunk = {
            type: "chunk",
            content: String(delta?.content ?? ""),
            done: choice.finish_reason === "stop"
          };
          yield item;
        }

        if (choice.finish_reason && deltaToolCalls.size > 0) {
          for (const call of deltaToolCalls.values()) {
            const toolCall: ToolCall = this.buildToolCall(
              call.id,
              call.name,
              call.arguments
            );
            if (toolReasoning) {
              toolCall._chatToolReasoning = { provider: this.provider, model, content: toolReasoning };
            }
            yield toolCall;
          }
          deltaToolCalls.clear();
        }

        // Always emit a terminal `done: true` chunk when the completion
        // finishes, regardless of reason. "stop" already emits one above; for
        // every other terminal reason (tool_calls, length, content_filter)
        // emit one here so consumers get a consistent end-of-stream marker.
        if (choice.finish_reason && choice.finish_reason !== "stop") {
          const doneChunk: Chunk = { type: "chunk", content: "", done: true };
          yield doneChunk;
        }
      }
    } catch (error) {
      throw this.handleCompatError(error, request);
    }
  }

  override async generateMessage(
    args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    if (this.usesResponsesApi(args.model)) {
      return super.generateMessage(args);
    }
    const { model } = args;
    const request = await this.buildChatRequest(args, false);

    log.debug("OpenAI-compatible chat request", {
      provider: this.provider,
      model
    });

    this.recordRequestPayload(request);
    let completion: Awaited<ReturnType<OpenAICompatClient["chatCompletions"]>>;
    try {
      completion = await this.getCompatClient().chatCompletions(request, {
        signal: args.signal
      });
    } catch (error) {
      throw this.handleCompatError(error, request);
    }

    let decoded;
    try {
      decoded = decodeChatCompletion(completion);
    } catch {
      // The decoder rejects exactly the bodies this path cannot turn into a
      // message; keep the wording callers already match on.
      throw new Error(`${this.provider} returned no choices`);
    }

    if (decoded.usage) this.trackUsage(model, decoded.usage);

    const reasoning = this.replaysChatToolReasoning(model)
      ? completion.choices?.[0]?.message?.reasoning_content
      : undefined;
    const toolCalls = decoded.toolCalls?.map((tc) => {
      const call = this.buildToolCall(tc.id, tc.name, tc.arguments);
      if (isNonEmptyString(reasoning)) {
        call._chatToolReasoning = { provider: this.provider, model, content: reasoning };
      }
      return call;
    });

    return {
      role: "assistant",
      content: decoded.content,
      toolCalls
    };
  }
}
