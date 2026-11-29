// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ModelRef } from "../types.js";
export type ChatCompleteInputs = {
    /** The Grok model. */
    model?: Connectable<ModelRef<"language_model">>;
    /** The prompt for text generation */
    prompt?: Connectable<string>;
    /** Optional system prompt to guide the model's behavior */
    system_prompt?: Connectable<string>;
    /** Sampling temperature. Higher values make output more random. */
    temperature?: Connectable<number>;
    /** Maximum number of tokens to generate */
    max_tokens?: Connectable<number>;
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
export declare function chatComplete(inputs: ChatCompleteInputs, options?: NodeOptions): NodeWithOutputs<ChatCompleteOutputs, "output">;
export type WebSearchInputs = {
    /** The Grok model to use for the search query. */
    model?: Connectable<ModelRef<"language_model">>;
    /** The question to research using live web/X search. */
    query?: Connectable<string>;
    /** auto lets Grok decide when to search, on forces search, off disables it. */
    search_mode?: Connectable<"auto" | "on" | "off">;
    /** Maximum number of search results to consider. */
    max_results?: Connectable<number>;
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
export declare function webSearch(inputs: WebSearchInputs, options?: NodeOptions): NodeWithOutputs<WebSearchOutputs>;
