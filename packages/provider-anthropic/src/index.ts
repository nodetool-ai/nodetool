import Anthropic, { type ClientOptions } from "@anthropic-ai/sdk";
import type { MessageCreateParamsStreaming } from "@anthropic-ai/sdk/resources/messages/messages.js";
import { safeFetch, type TextChunk, type TextProvider, type TextRequest, type TextUsage } from "@nodetool-ai/runtime-core";
import type { CoreNodeDefinition, NodeInputs } from "@nodetool-ai/nodes-core";
import type { ServerFeature } from "@nodetool-ai/server-features";

export interface AnthropicTextOptions {
  readonly apiKey: string;
  readonly baseURL?: string;
  readonly maxTokens?: number;
  readonly fetch?: typeof fetch;
}

/** Optional official-SDK text adapter using the shared egress policy. */
export class AnthropicTextProvider implements TextProvider {
  private readonly client: Anthropic;
  private readonly maxTokens: number;

  constructor(options: AnthropicTextOptions) {
    this.maxTokens = options.maxTokens ?? 4096;
    if (!Number.isSafeInteger(this.maxTokens) || this.maxTokens < 1) {
      throw new Error("Anthropic maxTokens must be a positive integer");
    }
    const transport = options.fetch ?? globalThis.fetch;
    const clientOptions: ClientOptions = {
      apiKey: options.apiKey,
      authToken: null,
      maxRetries: 0,
      fetch: async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        return safeFetch(url, init, 5, transport);
      }
    };
    if (options.baseURL) {
      clientOptions.baseURL = options.baseURL;
    }
    this.client = new Anthropic(clientOptions);
  }

  async *stream(request: TextRequest): AsyncIterable<TextChunk> {
    request.signal.throwIfAborted();
    const system = request.messages.filter(message => message.role === "system").map(message => message.content).join("\n\n");
    const messages = request.messages.filter(message => message.role !== "system").map(message => ({
      role: message.role === "assistant" ? "assistant" as const : "user" as const,
      content: message.content
    }));
    const parameters: MessageCreateParamsStreaming = {
      model: request.model,
      max_tokens: this.maxTokens,
      messages,
      stream: true
    };
    if (system) {
      parameters.system = system;
    }
    const stream = await this.client.messages.create(parameters, { signal: request.signal });
    let inputTokens = 0;
    let cacheCreationInputTokens = 0;
    let cacheReadInputTokens = 0;
    let outputTokens = 0;
    let stopped = false;
    for await (const event of stream) {
      request.signal.throwIfAborted();
      if (event.type === "message_start") {
        inputTokens = event.message.usage.input_tokens ?? inputTokens;
        cacheCreationInputTokens = event.message.usage.cache_creation_input_tokens ?? cacheCreationInputTokens;
        cacheReadInputTokens = event.message.usage.cache_read_input_tokens ?? cacheReadInputTokens;
        outputTokens = event.message.usage.output_tokens;
      } else if (event.type === "message_delta") {
        inputTokens = event.usage.input_tokens ?? inputTokens;
        cacheCreationInputTokens = event.usage.cache_creation_input_tokens ?? cacheCreationInputTokens;
        cacheReadInputTokens = event.usage.cache_read_input_tokens ?? cacheReadInputTokens;
        outputTokens = event.usage.output_tokens;
      } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        yield { done: false, text: event.delta.text };
      } else if (event.type === "message_stop") {
        stopped = true;
      }
    }
    request.signal.throwIfAborted();
    if (!stopped) {
      throw new Error("Anthropic stream ended without a terminal message");
    }
    const usage: TextUsage = {
      inputTokens: inputTokens + cacheCreationInputTokens + cacheReadInputTokens,
      outputTokens
    };
    yield { done: true, usage };
  }
}

export interface InstalledAnthropicFeatureHost extends AnthropicFeatureHost {
  readonly readSecret: (userId: string, key: string) => Promise<string | undefined>;
}

const installedFeature: ServerFeature<InstalledAnthropicFeatureHost> = {
  descriptor: { id: "provider-anthropic", apiVersion: 1, capabilities: ["provider:anthropic"], nodeTypes: ["anthropic.text.ChatComplete"] },
  activate: host => createAnthropicFeature(async userId => {
    const apiKey = await host.readSecret(userId, "ANTHROPIC_API_KEY");
    if (!apiKey) {
      throw new Error("Configure ANTHROPIC_API_KEY in the authenticated user's secrets");
    }
    return new AnthropicTextProvider({ apiKey });
  }).activate(host)
};

export default installedFeature;

type AnthropicProviderSource = TextProvider | ((userId: string) => TextProvider | Promise<TextProvider>);

function isProviderFactory(source: AnthropicProviderSource): source is Exclude<AnthropicProviderSource, TextProvider> {
  return typeof source === "function";
}

function isText(value: NodeInputs[string]): value is string {
  return typeof value === "string";
}

function isModelReference(value: NodeInputs[string]): value is { readonly id?: NodeInputs[string] } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveModelId(value: NodeInputs[string]): string {
  if (isText(value)) {
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  } else if (isModelReference(value) && isText(value.id)) {
    const trimmed = value.id.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  throw new Error("Anthropic model must be a non-empty string or an object with a non-empty string id");
}

export interface AnthropicFeatureHost {
  readonly execution: { readonly register: (definition: CoreNodeDefinition) => void };
}

/** Register the text node only when this installed feature is explicitly configured. */
export function createAnthropicFeature(
  provider: AnthropicProviderSource
): ServerFeature<AnthropicFeatureHost> {
  return {
    descriptor: { id: "provider-anthropic", apiVersion: 1, capabilities: ["provider:anthropic"], nodeTypes: ["anthropic.text.ChatComplete"] },
    activate: host => {
      host.execution.register({
        required: ["model", "prompt"],
        type: {
          nodeType: "anthropic.text.ChatComplete",
          propertyTypes: { model: "any", prompt: "str", text: "str" },
          supportsDynamicInputs: false,
          outputs: { output: "str" },
          descriptorDefaults: { input_mode: "buffered", is_streaming_output: true }
        },
        create: (_node, request) => ({
          process: async () => { throw new Error("Remote text nodes require streaming execution"); },
          async *genProcess(inputs, context) {
            const selected = isProviderFactory(provider) ? await provider(request.userId) : provider;
            const model = resolveModelId(inputs.model);
            let output = "";
            for await (const chunk of selected.stream({ model, messages: [{ role: "user", content: String(inputs.prompt ?? inputs.text ?? "") }], signal: context?.signal ?? request.signal })) {
              if (!chunk.done) {
                output += chunk.text;
                yield { output };
              } else {
                request.recordUsage?.(chunk.usage);
              }
            }
          }
        })
      });
    }
  };
}
