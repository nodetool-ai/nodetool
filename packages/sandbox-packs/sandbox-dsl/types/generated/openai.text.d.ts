// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ModelRef } from "../types.js";
export type EmbeddingInputs = {
    /** Input */
    input?: Connectable<string>;
    /** The model to use. */
    model?: Connectable<ModelRef<"embedding_model">>;
    /** Chunk Size */
    chunk_size?: Connectable<number>;
};
export interface EmbeddingOutputs {
    output: any[];
}
/**
 * Generate vector representations of text for semantic analysis.
 * embeddings, similarity, search, clustering, classification
 *
 * Uses OpenAI's embedding models to create dense vector representations of text.
 * These vectors capture semantic meaning, enabling:
 * - Semantic search
 * - Text clustering
 * - Document classification
 * - Recommendation systems
 * - Anomaly detection
 * - Measuring text similarity and diversity
 */
export declare function embedding(inputs: EmbeddingInputs, options?: NodeOptions): NodeWithOutputs<EmbeddingOutputs, "output">;
export type WebSearchInputs = {
    /** The search query to execute. */
    query?: Connectable<string>;
};
export interface WebSearchOutputs {
    output: string;
}
/**
 * Search the web with OpenAI's web-search models to answer queries from current information.
 * openai, web, search, internet, browsing, current, realtime
 */
export declare function webSearch(inputs: WebSearchInputs, options?: NodeOptions): NodeWithOutputs<WebSearchOutputs, "output">;
export type ModerationInputs = {
    /** The text content to check for policy violations. */
    input?: Connectable<string>;
    /** The moderation model to use. */
    model?: Connectable<"omni-moderation-latest" | "omni-moderation-2024-09-26" | "text-moderation-latest" | "text-moderation-stable">;
};
export interface ModerationOutputs {
    flagged: boolean;
    categories: Record<string, boolean>;
    category_scores: Record<string, number>;
}
/**
 * Check text content for potential policy violations using OpenAI's moderation API.
 * moderation, safety, content, filter, policy, harmful, toxic
 *
 * Uses OpenAI's moderation models to detect potentially harmful content including:
 * - Hate speech
 * - Harassment
 * - Self-harm content
 * - Sexual content
 * - Violence
 * - Graphic violence
 *
 * Returns flagged status and category scores for comprehensive content analysis.
 */
export declare function moderation(inputs: ModerationInputs, options?: NodeOptions): NodeWithOutputs<ModerationOutputs>;
