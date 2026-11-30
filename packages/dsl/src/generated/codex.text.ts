// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ModelRef } from "../types.js";

// Web Search — codex.text.WebSearch
export type WebSearchInputs = {
  /** The question to research on the web. */
  query?: Connectable<string>;
  /** The Codex model that searches. Leave empty for the first model your ChatGPT plan offers. */
  model?: Connectable<ModelRef<"language_model">>;
};

export interface WebSearchOutputs {
  text: string;
  sources: any[];
}

/**
 * Answer a query from current web pages with OpenAI's web search, on your ChatGPT sign-in instead of an API key.
 * codex, chatgpt, openai, web, search, internet, current, sources
 */
export function webSearch(inputs: WebSearchInputs, options?: NodeOptions): NodeWithOutputs<WebSearchOutputs> {
  return createNode("codex.text.WebSearch", inputs, { id: options?.id, outputNames: ["text", "sources"], outputTypes: {"text":"str","sources":"list"} });
}
