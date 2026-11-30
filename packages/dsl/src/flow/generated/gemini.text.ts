// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ModelRef } from "../../types.js";

// Grounded Search — gemini.text.GroundedSearch
export type GroundedSearchInputs = {
  /** The search query to execute */
  query?: string;
  /** The Gemini model to use for search */
  model?: ModelRef<"language_model">;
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
export function groundedSearch(inputs: GroundedSearchInputs): Promise<GroundedSearchOutputs> {
  return callNode<GroundedSearchOutputs>("gemini.text.GroundedSearch", inputs);
}

// Embedding — gemini.text.Embedding
export type EmbeddingInputs = {
  /** The text to embed. */
  input?: string;
  /** The embedding model to use */
  model?: ModelRef<"embedding_model">;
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
export function embedding(inputs: EmbeddingInputs): Promise<EmbeddingOutputs> {
  return callNode<EmbeddingOutputs>("gemini.text.Embedding", inputs);
}
