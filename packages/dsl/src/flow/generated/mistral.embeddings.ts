// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ModelRef } from "../../types.js";

// Embedding — mistral.embeddings.Embedding
export type EmbeddingInputs = {
  /** The text to embed */
  input?: string;
  /** The embedding model to use */
  model?: ModelRef<"embedding_model">;
  /** Size of text chunks for embedding */
  chunk_size?: number;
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
export function embedding(inputs: EmbeddingInputs): Promise<EmbeddingOutputs> {
  return callNode<EmbeddingOutputs>("mistral.embeddings.Embedding", inputs);
}
