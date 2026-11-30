// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ModelRef } from "../types.js";
export type GroundedSearchInputs = {
    /** The search query to execute */
    query?: Connectable<string>;
    /** The Gemini model that searches. */
    model?: Connectable<ModelRef<"language_model">>;
};
export interface GroundedSearchOutputs {
    results: string[];
    sources: any[];
    text: string;
}
/**
 * Search the web with Gemini on Vertex AI, grounded in Google Search results, billed to your Google Cloud project.
 * vertex, google cloud, gcp, gemini, search, grounding, web, sources
 */
export declare function groundedSearch(inputs: GroundedSearchInputs, options?: NodeOptions): NodeWithOutputs<GroundedSearchOutputs>;
export type EmbeddingInputs = {
    /** The text to embed. */
    input?: Connectable<string>;
    /** The embedding model. */
    model?: Connectable<ModelRef<"embedding_model">>;
};
export interface EmbeddingOutputs {
    output: any[];
}
/**
 * Embed text as a vector with Gemini embedding models on Vertex AI, billed to your Google Cloud project.
 * vertex, google cloud, gcp, gemini, embeddings, similarity, search, clustering
 */
export declare function embedding(inputs: EmbeddingInputs, options?: NodeOptions): NodeWithOutputs<EmbeddingOutputs, "output">;
