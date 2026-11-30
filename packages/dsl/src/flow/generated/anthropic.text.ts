// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ModelRef } from "../../types.js";

// Web Search — anthropic.text.WebSearch
export type WebSearchInputs = {
  /** The question to research on the web. */
  query?: string;
  /** The Claude model that searches and writes the answer. */
  model?: ModelRef<"language_model">;
};

export interface WebSearchOutputs {
  text: string;
  sources: any[];
}

/**
 * Answer a query from current web pages with Claude and Anthropic's built-in web search, on your Anthropic API key.
 * anthropic, claude, web, search, internet, current, sources
 */
export function webSearch(inputs: WebSearchInputs): Promise<WebSearchOutputs> {
  return callNode<WebSearchOutputs>("anthropic.text.WebSearch", inputs);
}
