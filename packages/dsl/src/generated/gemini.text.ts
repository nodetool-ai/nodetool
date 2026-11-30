// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ModelRef } from "../types.js";

// Grounded Search — gemini.text.GroundedSearch
export type GroundedSearchInputs = {
  /** The search query to execute */
  query?: Connectable<string>;
  /** The Gemini model to use for search */
  model?: Connectable<ModelRef<"language_model">>;
};

export interface GroundedSearchOutputs {
  results: string[];
  sources: any[];
  text: string;
}

/**
 * Search the web using Google's Gemini API with grounding capabilities.
 * google, search, grounded, web, gemini, ai
 *
 * This node uses Google's Gemini API to perform web searches and return structured results
 * with source information. Requires a Gemini API key.
 *
 * Use cases:
 * - Research current events and latest information
 * - Find reliable sources for fact-checking
 * - Gather web-based information with citations
 * - Get up-to-date information beyond the model's training data
 */
export function groundedSearch(inputs: GroundedSearchInputs, options?: NodeOptions): NodeWithOutputs<GroundedSearchOutputs> {
  return createNode("gemini.text.GroundedSearch", inputs, { id: options?.id, outputNames: ["results", "sources", "text"], outputTypes: {"results":"list[str]","sources":"list[source]","text":"str"} });
}

// Embedding — gemini.text.Embedding
export type EmbeddingInputs = {
  /** The text to embed. */
  input?: Connectable<string>;
  /** The embedding model to use */
  model?: Connectable<ModelRef<"embedding_model">>;
};

export interface EmbeddingOutputs {
  output: any[];
}

/**
 * Generate vector representations of text for semantic analysis using Google's Gemini API.
 * embeddings, similarity, search, clustering, classification, gemini
 *
 * Uses Google's text embedding models to create dense vector representations of text.
 * These vectors capture semantic meaning, enabling:
 * - Semantic search
 * - Text clustering
 * - Document classification
 * - Recommendation systems
 * - Anomaly detection
 * - Measuring text similarity and diversity
 */
export function embedding(inputs: EmbeddingInputs, options?: NodeOptions): NodeWithOutputs<EmbeddingOutputs, "output"> {
  return createNode("gemini.text.Embedding", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list"}, defaultOutput: "output" });
}
