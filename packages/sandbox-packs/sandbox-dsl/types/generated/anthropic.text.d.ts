// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ModelRef } from "../types.js";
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
 * Answer a query from current web pages with Claude and Anthropic's built-in web search, on your Anthropic API key.
 * anthropic, claude, web, search, internet, current, sources
 */
export declare function webSearch(inputs: WebSearchInputs, options?: NodeOptions): NodeWithOutputs<WebSearchOutputs>;
