// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ModelRef } from "../types.js";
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
export declare function webSearch(inputs: WebSearchInputs, options?: NodeOptions): NodeWithOutputs<WebSearchOutputs>;
