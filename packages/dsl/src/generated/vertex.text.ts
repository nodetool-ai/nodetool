// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ModelRef } from "../types.js";

// Grounded Search — vertex.text.GroundedSearch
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
export function groundedSearch(inputs: GroundedSearchInputs, options?: NodeOptions): NodeWithOutputs<GroundedSearchOutputs> {
  return createNode("vertex.text.GroundedSearch", inputs, { id: options?.id, outputNames: ["results", "sources", "text"], outputTypes: {"results":"list[str]","sources":"list[source]","text":"str"} });
}

// Embedding — vertex.text.Embedding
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
export function embedding(inputs: EmbeddingInputs, options?: NodeOptions): NodeWithOutputs<EmbeddingOutputs, "output"> {
  return createNode("vertex.text.Embedding", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list"}, defaultOutput: "output" });
}
