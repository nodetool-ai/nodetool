// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ModelRef } from "../../types.js";

// Embedding — openai.text.Embedding
export type EmbeddingInputs = {
  /** Input */
  input?: string;
  /** The model to use. */
  model?: ModelRef<"embedding_model">;
  /** Chunk Size */
  chunk_size?: number;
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
export function embedding(inputs: EmbeddingInputs): Promise<EmbeddingOutputs> {
  return callNode<EmbeddingOutputs>("openai.text.Embedding", inputs);
}

// Web Search — openai.text.WebSearch
export type WebSearchInputs = {
  /** The search query to execute. */
  query?: string;
};

export interface WebSearchOutputs {
  output: string;
}

/**
 * Search the web with OpenAI's web-search models to answer queries from current information.
 * openai, web, search, internet, browsing, current, realtime
 */
export function webSearch(inputs: WebSearchInputs): Promise<WebSearchOutputs> {
  return callNode<WebSearchOutputs>("openai.text.WebSearch", inputs);
}

// Moderation — openai.text.Moderation
export type ModerationInputs = {
  /** The text content to check for policy violations. */
  input?: string;
  /** The moderation model to use. */
  model?: "omni-moderation-latest" | "omni-moderation-2024-09-26" | "text-moderation-latest" | "text-moderation-stable";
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
export function moderation(inputs: ModerationInputs): Promise<ModerationOutputs> {
  return callNode<ModerationOutputs>("openai.text.Moderation", inputs);
}
