// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ModelRef } from "../../types.js";

// Chat Complete — xai.text.ChatComplete
export type ChatCompleteInputs = {
  /** The Grok model. */
  model?: ModelRef<"language_model">;
  /** The prompt for text generation */
  prompt?: string;
  /** Optional system prompt to guide the model's behavior */
  system_prompt?: string;
  /** Sampling temperature. Higher values make output more random. */
  temperature?: number;
  /** Maximum number of tokens to generate */
  max_tokens?: number;
};

export interface ChatCompleteOutputs {
  output: string;
}

/**
 * Generate text using xAI's Grok chat completion models.
 * xai, grok, chat, ai, text generation, llm, completion
 *
 * Uses xAI's Grok models to generate responses from prompts via the
 * OpenAI-compatible chat completions endpoint. Requires an xAI API key.
 *
 * Use cases:
 * - Generate text responses to prompts
 * - Build conversational AI applications
 * - Summarize, rewrite, and classify text
 * - Reasoning tasks with Grok models
 */
export function chatComplete(inputs: ChatCompleteInputs): Promise<ChatCompleteOutputs> {
  return callNode<ChatCompleteOutputs>("xai.text.ChatComplete", inputs);
}

// Web Search — xai.text.WebSearch
export type WebSearchInputs = {
  /** The Grok model to use for the search query. */
  model?: ModelRef<"language_model">;
  /** The question to research using live web/X search. */
  query?: string;
  /** auto lets Grok decide when to search, on forces search, off disables it. */
  search_mode?: "auto" | "on" | "off";
  /** Maximum number of search results to consider. */
  max_results?: number;
};

export interface WebSearchOutputs {
  output: string;
  citations: string[];
}

/**
 * Answer questions using Grok with xAI Live Search over the web and X.
 * xai, grok, search, web, live, realtime, citations
 *
 * Uses xAI's Live Search (search_parameters) so Grok can pull in
 * real-time information from the web and X to answer the query.
 * Requires an xAI API key.
 *
 * Use cases:
 * - Answer questions about current events
 * - Research with up-to-date sources
 * - Summarize recent news
 */
export function webSearch(inputs: WebSearchInputs): Promise<WebSearchOutputs> {
  return callNode<WebSearchOutputs>("xai.text.WebSearch", inputs);
}
