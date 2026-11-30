// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ModelRef } from "../types.js";

// Web Search — claude_code.text.WebSearch
export type WebSearchInputs = {
  /** The question to research on the web. */
  query?: Connectable<string>;
  /** The Claude model that searches and writes the answer. */
  model?: Connectable<ModelRef<"language_model">>;
};

export interface WebSearchOutputs {
  text: string;
  sources: any[];
}

/**
 * Answer a query from current web pages with Claude Code's web search, on your Claude Pro or Max subscription.
 * claude code, claude, subscription, web, search, internet, current
 */
export function webSearch(inputs: WebSearchInputs, options?: NodeOptions): NodeWithOutputs<WebSearchOutputs> {
  return createNode("claude_code.text.WebSearch", inputs, { id: options?.id, outputNames: ["text", "sources"], outputTypes: {"text":"str","sources":"list"} });
}
