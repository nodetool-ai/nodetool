// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ModelRef } from "../types.js";

// Embedding — mistral.embeddings.Embedding
export type EmbeddingInputs = {
  /** The text to embed */
  input?: Connectable<string>;
  /** The embedding model to use */
  model?: Connectable<ModelRef<"embedding_model">>;
  /** Size of text chunks for embedding */
  chunk_size?: Connectable<number>;
};

export interface EmbeddingOutputs {
  output: any[];
}

/**
 * Generate vector embeddings using Mistral AI.
 * mistral, embeddings, vectors, semantic, similarity, search
 *
 * Uses Mistral AI's embedding model to create dense vector representations of text.
 * These vectors capture semantic meaning, enabling:
 * - Semantic search
 * - Text clustering
 * - Document classification
 * - Recommendation systems
 * - Measuring text similarity
 *
 * Requires a Mistral API key.
 */
export function embedding(inputs: EmbeddingInputs, options?: NodeOptions): NodeWithOutputs<EmbeddingOutputs, "output"> {
  return createNode("mistral.embeddings.Embedding", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list"}, defaultOutput: "output" });
}
