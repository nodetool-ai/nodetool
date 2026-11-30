// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef, ModelRef } from "../../types.js";

// Collection — vector.Collection
export type CollectionInputs = {
  /** The name of the collection to create */
  name?: string;
  /** Model to use for embedding, search for nomic-embed-text and download it */
  embedding_model?: ModelRef<"llama_model">;
};

export interface CollectionOutputs {
  output: any;
}

/**
 * Get or create a named vector database collection for storing embeddings.
 * vector, embedding, collection, RAG, get, create
 */
export function collection(inputs: CollectionInputs): Promise<CollectionOutputs> {
  return callNode<CollectionOutputs>("vector.Collection", inputs);
}

// Count Documents — vector.Count
export type CountInputs = {
  /** The collection to count */
  collection?: unknown;
};

export interface CountOutputs {
  output: number;
}

/**
 * Count the number of documents in a collection.
 * vector, embedding, collection, RAG
 */
export function count(inputs: CountInputs): Promise<CountOutputs> {
  return callNode<CountOutputs>("vector.Count", inputs);
}

// Get Documents — vector.GetDocuments
export type GetDocumentsInputs = {
  /** The collection to get */
  collection?: unknown;
  /** The ids of the documents to get */
  ids?: string[];
  /** The limit of the documents to get */
  limit?: number;
  /** The offset of the documents to get */
  offset?: number;
};

export interface GetDocumentsOutputs {
  output: string[];
}

/**
 * Get documents from a collection.
 * vector, embedding, collection, RAG, retrieve
 */
export function getDocuments(inputs: GetDocumentsInputs): Promise<GetDocumentsOutputs> {
  return callNode<GetDocumentsOutputs>("vector.GetDocuments", inputs);
}

// Peek — vector.Peek
export type PeekInputs = {
  /** The collection to peek */
  collection?: unknown;
  /** The limit of the documents to peek */
  limit?: number;
};

export interface PeekOutputs {
  output: string[];
}

/**
 * Peek at the documents in a collection.
 * vector, embedding, collection, RAG, preview
 */
export function peek(inputs: PeekInputs): Promise<PeekOutputs> {
  return callNode<PeekOutputs>("vector.Peek", inputs);
}

// Index Image — vector.IndexImage
export type IndexImageInputs = {
  /** The collection to index */
  collection?: unknown;
  /** The image asset to index */
  image: ImageRef;
  /** The ID to associate with the image, defaults to the URI of the image */
  index_id?: string;
  /** The metadata to associate with the image */
  metadata?: Record<string, unknown>;
  /** Whether to upsert the images */
  upsert?: boolean;
};

export interface IndexImageOutputs {
  output: any;
}

/**
 * Index a list of image assets or files. Outputs the collection once indexing finishes, so a query can wait for it.
 * vector, embedding, collection, RAG, index, image, batch
 */
export function indexImage(inputs: IndexImageInputs): Promise<IndexImageOutputs> {
  return callNode<IndexImageOutputs>("vector.IndexImage", inputs);
}

// Index Embedding — vector.IndexEmbedding
export type IndexEmbeddingInputs = {
  /** The collection to index */
  collection?: unknown;
  /** The embedding to index */
  embedding?: unknown[];
  /** The ID to associate with the embedding */
  index_id?: string | string[];
  /** The metadata to associate with the embedding */
  metadata?: Record<string, unknown> | Record<string, unknown>[];
};

export interface IndexEmbeddingOutputs {
  output: any;
}

/**
 * Index a single embedding vector into a collection with optional metadata. Creates a searchable entry that can be queried for similarity matching. Outputs the collection once indexing finishes, so a query can wait for it.
 * vector, index, embedding, storage, RAG
 */
export function indexEmbedding(inputs: IndexEmbeddingInputs): Promise<IndexEmbeddingOutputs> {
  return callNode<IndexEmbeddingOutputs>("vector.IndexEmbedding", inputs);
}

// Index Text Chunk — vector.IndexTextChunk
export type IndexTextChunkInputs = {
  /** The collection to index */
  collection?: unknown;
  /** The document ID to associate with the text chunk */
  document_id?: string;
  /** The text to index */
  text?: string;
  /** The metadata to associate with the text chunk */
  metadata?: Record<string, unknown>;
};

export interface IndexTextChunkOutputs {
  output: any;
}

/**
 * Index a single text chunk. Outputs the collection once indexing finishes, so a query can wait for it.
 * vector, embedding, collection, RAG, index, text, chunk
 */
export function indexTextChunk(inputs: IndexTextChunkInputs): Promise<IndexTextChunkOutputs> {
  return callNode<IndexTextChunkOutputs>("vector.IndexTextChunk", inputs);
}

// Index Aggregated Text — vector.IndexAggregatedText
export type IndexAggregatedTextInputs = {
  /** The collection to index */
  collection?: unknown;
  /** The document to index */
  document?: string;
  /** The document ID to associate with the text */
  document_id?: string;
  /** The metadata to associate with the text */
  metadata?: Record<string, unknown>;
  /** List of text chunks to index */
  text_chunks?: (unknown | string)[];
  /** The aggregation method to use for the embeddings. */
  aggregation?: "mean" | "max" | "min" | "sum";
};

export interface IndexAggregatedTextOutputs {
  output: any;
}

/**
 * Index multiple text chunks at once with aggregated embeddings from Ollama. Outputs the collection once indexing finishes, so a query can wait for it.
 * vector, embedding, collection, RAG, index, text, chunk, batch, ollama
 */
export function indexAggregatedText(inputs: IndexAggregatedTextInputs): Promise<IndexAggregatedTextOutputs> {
  return callNode<IndexAggregatedTextOutputs>("vector.IndexAggregatedText", inputs);
}

// Index String — vector.IndexString
export type IndexStringInputs = {
  /** The collection to index */
  collection?: unknown;
  /** Text content to index */
  text?: string;
  /** Document ID to associate with the text content */
  document_id?: string;
  /** The metadata to associate with the text */
  metadata?: Record<string, unknown>;
};

export interface IndexStringOutputs {
  output: any;
}

/**
 * Index a string with a Document ID to a collection. Outputs the collection once indexing finishes, so a query can wait for it.
 * vector, embedding, collection, RAG, index, text, string
 */
export function indexString(inputs: IndexStringInputs): Promise<IndexStringOutputs> {
  return callNode<IndexStringOutputs>("vector.IndexString", inputs);
}

// Query Image — vector.QueryImage
export type QueryImageInputs = {
  /** The collection to query */
  collection?: unknown;
  /** The image to query */
  image: ImageRef;
  /** The number of results to return */
  n_results?: number;
};

export interface QueryImageOutputs {
  ids: string[];
  documents: string[];
  metadatas: Record<string, any>[];
  distances: number[];
}

/**
 * Query the index for similar images.
 * vector, RAG, query, image, search, similarity
 */
export function queryImage(inputs: QueryImageInputs): Promise<QueryImageOutputs> {
  return callNode<QueryImageOutputs>("vector.QueryImage", inputs);
}

// Query Text — vector.QueryText
export type QueryTextInputs = {
  /** The collection to query */
  collection?: unknown;
  /** The text to query */
  text?: string;
  /** The number of results to return */
  n_results?: number;
};

export interface QueryTextOutputs {
  ids: string[];
  documents: string[];
  metadatas: Record<string, any>[];
  distances: number[];
}

/**
 * Query the index for similar text.
 * vector, RAG, query, text, search, similarity
 */
export function queryText(inputs: QueryTextInputs): Promise<QueryTextOutputs> {
  return callNode<QueryTextOutputs>("vector.QueryText", inputs);
}

// Remove Overlap — vector.RemoveOverlap
export type RemoveOverlapInputs = {
  /** List of strings to process for overlap removal */
  documents?: string[];
  /** Minimum number of words that must overlap to be considered */
  min_overlap_words?: number;
};

export interface RemoveOverlapOutputs {
  documents: string[];
}

/**
 * Removes overlapping words between consecutive strings in a list. Splits text into words and matches word sequences for more accurate overlap detection.
 * vector, RAG, query, text, processing, overlap, deduplication
 */
export function removeOverlap(inputs: RemoveOverlapInputs): Promise<RemoveOverlapOutputs> {
  return callNode<RemoveOverlapOutputs>("vector.RemoveOverlap", inputs);
}

// Hybrid Search — vector.HybridSearch
export type HybridSearchInputs = {
  /** The collection to query */
  collection?: unknown;
  /** The text to query */
  text?: string;
  /** The number of final results to return */
  n_results?: number;
  /** Constant for reciprocal rank fusion (default: 60.0) */
  k_constant?: number;
  /** Minimum length for keyword tokens */
  min_keyword_length?: number;
};

export interface HybridSearchOutputs {
  ids: string[];
  documents: string[];
  metadatas: Record<string, any>[];
  distances: number[];
  scores: number[];
}

/**
 * Fuse a semantic ranking with a keyword-filtered semantic ranking via reciprocal rank fusion. The keyword leg runs the same semantic query constrained to documents containing the query tokens, so documents matching on both legs rank higher.
 * vector, RAG, query, semantic, text, similarity
 */
export function hybridSearch(inputs: HybridSearchInputs): Promise<HybridSearchOutputs> {
  return callNode<HybridSearchOutputs>("vector.HybridSearch", inputs);
}
