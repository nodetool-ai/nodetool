// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ModelRef } from "../../types.js";

// Web Search — codex.text.WebSearch
export type WebSearchInputs = {
  /** The question to research on the web. */
  query?: string;
  /** The Codex model that searches. Leave empty for the first model your ChatGPT plan offers. */
  model?: ModelRef<"language_model">;
};

export interface WebSearchOutputs {
  text: string;
  sources: any[];
}

/**
 * Answer a query from current web pages with OpenAI's web search, on your ChatGPT sign-in instead of an API key.
 * codex, chatgpt, openai, web, search, internet, current, sources
 */
export function webSearch(inputs: WebSearchInputs): Promise<WebSearchOutputs> {
  return callNode<WebSearchOutputs>("codex.text.WebSearch", inputs);
}
