// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ModelRef } from "../types.js";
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
export declare function embedding(inputs: EmbeddingInputs, options?: NodeOptions): NodeWithOutputs<EmbeddingOutputs, "output">;
