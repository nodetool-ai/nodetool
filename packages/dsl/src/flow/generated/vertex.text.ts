// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ModelRef } from "../../types.js";

// Grounded Search — vertex.text.GroundedSearch
export type GroundedSearchInputs = {
  /** The search query to execute */
  query?: string;
  /** The Gemini model that searches. */
  model?: ModelRef<"language_model">;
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
export function groundedSearch(inputs: GroundedSearchInputs): Promise<GroundedSearchOutputs> {
  return callNode<GroundedSearchOutputs>("vertex.text.GroundedSearch", inputs);
}

// Embedding — vertex.text.Embedding
export type EmbeddingInputs = {
  /** The text to embed. */
  input?: string;
  /** The embedding model. */
  model?: ModelRef<"embedding_model">;
};

export interface EmbeddingOutputs {
  output: any[];
}

/**
 * Embed text as a vector with Gemini embedding models on Vertex AI, billed to your Google Cloud project.
 * vertex, google cloud, gcp, gemini, embeddings, similarity, search, clustering
 */
export function embedding(inputs: EmbeddingInputs): Promise<EmbeddingOutputs> {
  return callNode<EmbeddingOutputs>("vertex.text.Embedding", inputs);
}
